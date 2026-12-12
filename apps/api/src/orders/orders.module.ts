import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  OrderCreateSchema,
  OrderUpdateSchema,
  ConfirmoConciliacionQuerySchema,
  PaymentCreateSchema,
  RangoQuerySchema,
  fechasDelEncargo,
  orderBalance,
  orderPaid,
  orderTotal,
  usdDesdeMoneda,
  AbonoRedondeaACeroError,
  type OrderCreateDto,
  type OrderLineDto,
  type OrderLine,
  type OrderUpdateDto,
  type ConfirmoConciliacionQueryDto,
  type PaymentCreateDto,
  type RangoQueryDto,
} from '@calc3d/shared';
import { Prisma } from '@prisma/client';
import { Entidad, Permiso } from '../permisos/decoradores';
import { exigirAbonoPermitido, exigirReglasDeEncargo } from '../permisos/reglas-de-encargo';
import type { Rol } from '@calc3d/shared';
import { CurrentUser, type AuthUser } from '../common/auth-user';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ExchangeRatesModule } from '../exchange-rates/exchange-rates.module';
import { ExchangeRatesService } from '../exchange-rates/exchange-rates.service';
import { exigirConfirmacionDeConciliacion } from '../common/conciliacion-guard';
import { PrismaService } from '../prisma/prisma.service';
import { DocumentsModule } from '../documents/documents.module';
import { DeliveryNoteService } from '../documents/delivery-note.service';
import { RecostService } from '../store/recost.service';
import { StoreModule } from '../store/store.module';

/** Añade total/abonado/saldo (derivados) a un pedido con sus pagos incluidos. */
function withTotals<T extends { lines: unknown; payments: { amount: unknown }[] }>(order: T) {
  const lines = (order.lines as OrderLine[]) ?? [];
  const paid = (order.payments ?? []).map((p) => Number(p.amount));
  return {
    ...order,
    total: orderTotal(lines),
    paid: orderPaid(paid),
    balance: orderBalance(lines, paid),
  };
}

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rates: ExchangeRatesService,
    private readonly recost: RecostService,
  ) {}

  async list(organizationId: string) {
    const orders = await this.prisma.order.findMany({
      where: { organizationId },
      include: {
        client: { select: { id: true, name: true, phone: true } },
        payments: { select: { amount: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return orders.map(withTotals);
  }

  /** Abonos de la organización en un rango [from, to] (para el dashboard de caja). */
  listPayments(organizationId: string, from?: string, to?: string) {
    const gte = from ? new Date(from) : undefined;
    const lte = to ? new Date(`${to}T23:59:59.999Z`) : undefined;
    return this.prisma.payment.findMany({
      where: {
        organizationId,
        ...(gte || lte ? { date: { ...(gte && { gte }), ...(lte && { lte }) } } : {}),
      },
      orderBy: { date: 'desc' },
    });
  }

  async get(organizationId: string, id: string) {
    const order = await this.prisma.order.findFirst({
      where: { id, organizationId },
      include: {
        client: true,
        payments: { orderBy: { date: 'desc' } },
      },
    });
    if (!order) throw new NotFoundException('Pedido no encontrado');
    return withTotals(order);
  }

  async create(organizationId: string, dto: OrderCreateDto, rol: Rol) {
    exigirReglasDeEncargo(rol, null, dto);
    // Correlativo por organización a prueba de concurrencia: el mayor code + 1.
    const last = await this.prisma.order.findFirst({
      where: { organizationId },
      orderBy: { code: 'desc' },
      select: { code: true },
    });
    const code = (last?.code ?? 0) + 1;
    const exchangeRates = await this.rates.snapshotJson(organizationId, dto.currencyLabel);
    return this.prisma.order.create({
      data: {
        organizationId,
        clientId: dto.clientId,
        code,
        deliveryDate: dto.deliveryDate ? new Date(dto.deliveryDate) : null,
        status: dto.status,
        // Un encargo puede NACER listo o entregado (se carga después de hecho).
        ...fechasDelEncargo(dto.status ?? 'QUOTED', { readyAt: null, deliveredAt: null }, new Date()),
        notes: dto.notes ?? null,
        lines: (await this.prepararLineas(organizationId, dto.lines ?? [], [])) as unknown as Prisma.InputJsonValue,
        currencyLabel: dto.currencyLabel ?? null,
        exchangeRates,
        originChannel: dto.originChannel ?? null,
        campaignId: dto.campaignId ?? null,
        // Medición de la producción: se cargan al imprimir, no al tomar el
        // pedido, así que casi siempre entran vacíos y se completan después.
        printerId: dto.printerId ?? null,
        reprints: dto.reprints ?? null,
      },
    });
  }

  async update(organizationId: string, id: string, dto: OrderUpdateDto, rol: Rol) {
    const actual = await this.ensureOwned(organizationId, id);
    exigirReglasDeEncargo(rol, actual, dto);
    const lineas = dto.lines
      ? await this.prepararLineas(organizationId, dto.lines, (actual.lines as unknown as OrderLineDto[]) ?? [])
      : undefined;
    return this.prisma.order.update({
      where: { id },
      data: {
        ...(dto.clientId && { clientId: dto.clientId }),
        ...(dto.deliveryDate !== undefined && {
          deliveryDate: dto.deliveryDate ? new Date(dto.deliveryDate) : null,
        }),
        ...(dto.status && { status: dto.status }),
        // Las fechas solo se recalculan si el estado CAMBIA: re-guardar el mismo estado
        // no puede mover el día en que se entregó.
        ...(dto.status &&
          dto.status !== actual.status &&
          fechasDelEncargo(dto.status, { readyAt: actual.readyAt, deliveredAt: actual.deliveredAt }, new Date())),
        ...(dto.notes !== undefined && { notes: dto.notes ?? null }),
        ...(dto.originChannel !== undefined && { originChannel: dto.originChannel ?? null }),
        ...(dto.campaignId !== undefined && { campaignId: dto.campaignId ?? null }),
        ...(dto.printerId !== undefined && { printerId: dto.printerId ?? null }),
        ...(dto.reprints !== undefined && { reprints: dto.reprints ?? null }),
        ...(lineas && { lines: lineas as unknown as Prisma.InputJsonValue }),
        // Cambiar la moneda elegida re-congela la tasa del documento.
        ...(dto.currencyLabel !== undefined && {
          currencyLabel: dto.currencyLabel,
          exchangeRates:
            (await this.rates.snapshotJson(organizationId, dto.currencyLabel)) ?? Prisma.DbNull,
        }),
      },
    });
  }

  async remove(organizationId: string, id: string) {
    await this.ensureOwned(organizationId, id);
    await this.prisma.order.delete({ where: { id } });
    return { ok: true };
  }

  /**
   * UN ABONO. Dos caminos, y el que decide es el cuerpo (ver
   * `PaymentCreateSchema`).
   *
   * - **En USD**: como siempre. Se congela la tasa VIGENTE de la moneda del
   *   pedido, para poder reconciliar en Bs aunque el total se muestre en vivo.
   * - **En otra moneda** (2026-11-07): el dueño manda los bolívares y la tasa
   *   que COBRÓ, que puede no ser la vigente, y el **servidor deriva el USD**.
   *
   * ⚠️ El USD nunca sale del cuerpo en el segundo camino: lo calcula
   * `usdDesdeMoneda`. Si viajara, cualquiera acreditaría lo que quisiera
   * diciendo que pagó en bolívares. El schema además lo PROHÍBE, así que un
   * intento es un 400 y no un dato descartado en silencio.
   *
   * ⚠️ Pasarse del saldo NO se bloquea: con diferencia cambiaria pasarse unos
   * centavos es el caso real, y trabar ahí sería trabar justo lo que esto
   * viene a resolver. El panel avisa antes de guardar.
   */
  async addPayment(organizationId: string, orderId: string, dto: PaymentCreateDto, rol: Rol) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, organizationId },
      select: { currencyLabel: true, status: true },
    });
    if (!order) throw new NotFoundException('Pedido no encontrado');
    exigirAbonoPermitido(rol, order);
    // Un abono es plata que entra a la caja en `dto.date`.
    await exigirConfirmacionDeConciliacion(this.prisma, organizationId, [dto.date], dto.confirmoConciliacion);

    if (dto.amountForeign != null && dto.rate != null && dto.currencyLabel != null) {
      // La moneda tiene que existir en las tasas del negocio: de ahí sale el
      // `currencyCode` con el que después se formatea el recibo. La TASA, en
      // cambio, es la que escribió el dueño — es el punto de todo esto.
      const moneda = await this.rateForLabel(organizationId, dto.currencyLabel);
      if (!moneda) {
        throw new BadRequestException(
          `Ya no existe la tasa "${dto.currencyLabel}". Cárgala en Configuración → Moneda y vuelve a intentar.`,
        );
      }
      // ⚠️ El motor lanza si los Bs no llegan ni a 0,0001 USD a esa tasa: un
      // abono de $0 no baja el saldo. Sin esta traducción saldría como 500.
      let amount: number;
      try {
        amount = usdDesdeMoneda(dto.amountForeign, dto.rate);
      } catch (e) {
        if (e instanceof AbonoRedondeaACeroError) {
          throw new BadRequestException(
            `Lo cobrado (${dto.amountForeign} ${moneda.currencyCode}) a la tasa ${dto.rate} no llega ni a un centavo de dólar, así que no bajaría el saldo del pedido. Revisa el monto o la tasa que escribiste.`,
          );
        }
        throw e;
      }
      await this.prisma.payment.create({
        data: {
          orderId,
          organizationId,
          date: new Date(dto.date),
          amount,
          amountForeign: dto.amountForeign,
          note: dto.note ?? null,
          rate: dto.rate,
          currencyCode: moneda.currencyCode,
          currencyLabel: moneda.label,
        },
      });
      return this.get(organizationId, orderId);
    }

    const frozen = order.currencyLabel
      ? await this.rateForLabel(organizationId, order.currencyLabel)
      : null;
    await this.prisma.payment.create({
      data: {
        orderId,
        organizationId,
        date: new Date(dto.date),
        amount: dto.amount!,
        note: dto.note ?? null,
        rate: frozen?.rate ?? null,
        currencyCode: frozen?.currencyCode ?? null,
        currencyLabel: frozen?.label ?? null,
      },
    });
    return this.get(organizationId, orderId);
  }

  /** Tasa vigente de una moneda con nombre, o null si ya no existe. */
  private async rateForLabel(organizationId: string, label: string) {
    const live = await this.rates.latest(organizationId);
    return live.find((r) => r.label === label) ?? null;
  }

  /**
   * Cierra el pedido en bolívares: re-congela `exchangeRates` a la tasa de HOY de
   * la moneda elegida y marca `settledAt`. A partir de aquí los Bs dejan de ser en
   * vivo y quedan finales. Idempotente: si ya está cerrado, no re-congela.
   */
  async settle(organizationId: string, id: string) {
    const order = await this.prisma.order.findFirst({ where: { id, organizationId } });
    if (!order) throw new NotFoundException('Pedido no encontrado');
    if (order.settledAt) return this.get(organizationId, id);
    const exchangeRates = await this.rates.snapshotJson(organizationId, order.currencyLabel);
    await this.prisma.order.update({
      where: { id },
      data: { settledAt: new Date(), ...(exchangeRates ? { exchangeRates } : {}) },
    });
    return this.get(organizationId, id);
  }

  async removePayment(
    organizationId: string,
    orderId: string,
    paymentId: string,
    confirmoConciliacion?: boolean,
  ) {
    const payment = await this.prisma.payment.findFirst({
      where: { id: paymentId, orderId, organizationId },
    });
    if (!payment) throw new NotFoundException('Abono no encontrado');
    await exigirConfirmacionDeConciliacion(this.prisma, organizationId, [payment.date], confirmoConciliacion);
    await this.prisma.payment.delete({ where: { id: paymentId } });
    return this.get(organizationId, orderId);
  }

  private async ensureOwned(organizationId: string, id: string) {
    const found = await this.prisma.order.findFirst({ where: { id, organizationId } });
    if (!found) throw new NotFoundException('Pedido no encontrado');
    return found;
  }

  /**
   * VALIDA Y CONGELA las líneas que nacen de un producto de la tienda.
   *
   * - El producto tiene que ser de ESTA organización (el `where` lleva
   *   `organizationId`: sin él, un id ajeno ataría el encargo a otro negocio).
   * - Cada `grupo`/`valor` tiene que existir en la ficha; se RECHAZA, no se
   *   ignora (mismo criterio que `priceItems` de la bandeja).
   * - El PRECIO no se valida: el dueño cobra lo que quiera.
   * - `unitCost` AUSENTE = congelar el costo de hoy de la ficha (null si no
   *   tiene costeo). `null` o un número enviados se respetan tal cual.
   * - En una edición, una línea IGUAL a una ya guardada (mismo producto y
   *   mismas opciones, en el mismo orden) no se revalida: el producto pudo
   *   cambiar o borrarse y el pedido viejo no puede romperse por eso. Si llega
   *   SIN la clave `unitCost`, recupera el de la guardada (no se pierde ni se
   *   recostea). Una cambiada o nueva sin la clave congela `costNow`.
   * - Dos valores del MISMO grupo es 400: los recargos se sumarían dos veces.
   */
  private async prepararLineas(
    organizationId: string,
    lineas: OrderLineDto[],
    guardadas: OrderLineDto[],
  ): Promise<OrderLineDto[]> {
    // Las intactas por firma, en orden: cada una entrega su `unitCost` a UNA línea que llega.
    const intactas = new Map<string, OrderLineDto[]>();
    for (const g of guardadas) {
      if (!g.productId) continue;
      intactas.set(firmaDeLinea(g), [...(intactas.get(firmaDeLinea(g)) ?? []), g]);
    }
    const aValidar: OrderLineDto[] = [];
    const conservadas = lineas.map((l) => {
      if (!l.productId) return l;
      const gemela = intactas.get(firmaDeLinea(l))?.shift();
      if (!gemela) {
        aValidar.push(l);
        return l;
      }
      // Defensa: si el panel no devolvió la clave, el costo congelado no se pierde.
      if (l.unitCost !== undefined || gemela.unitCost === undefined) return l;
      return { ...l, unitCost: gemela.unitCost };
    });
    if (aValidar.length === 0) return conservadas;

    const ids = [...new Set(aValidar.map((l) => l.productId as string))];
    const productos = await this.prisma.storeProduct.findMany({
      where: { organizationId, id: { in: ids } },
      include: { optionGroups: { include: { options: true } } },
    });
    const porId = new Map(productos.map((p) => [p.id, p]));
    let catalogo: Awaited<ReturnType<RecostService['loadCatalog']>> | undefined;

    const resultado: OrderLineDto[] = [];
    for (const linea of conservadas) {
      if (!aValidar.includes(linea)) {
        resultado.push(linea);
        continue;
      }
      const producto = porId.get(linea.productId as string);
      if (!producto) {
        throw new BadRequestException(
          `El producto de la línea "${linea.description}" no existe en tu catálogo. Quítalo o elige otro.`,
        );
      }
      const gruposVistos = new Set<string>();
      for (const { grupo, valor } of linea.options ?? []) {
        if (gruposVistos.has(grupo)) {
          throw new BadRequestException(
            `La línea "${linea.description}" trae dos valores del grupo "${grupo}". Elige uno solo.`,
          );
        }
        gruposVistos.add(grupo);
        const g = producto.optionGroups.find((x) => x.name === grupo);
        if (!g) {
          throw new BadRequestException(`El producto no tiene el grupo de opciones "${grupo}".`);
        }
        if (!g.options.some((o) => o.value === valor)) {
          throw new BadRequestException(`El grupo "${grupo}" no tiene la opción "${valor}".`);
        }
      }
      if (linea.unitCost !== undefined) {
        resultado.push(linea);
        continue;
      }
      catalogo ??= await this.recost.loadCatalog(organizationId);
      const costo = (await this.recost.recost(organizationId, producto, catalogo))?.costNow;
      resultado.push({ ...linea, unitCost: costo ?? null });
    }
    return resultado;
  }
}

/**
 * Firma de una línea de producto para reconocerla entre la edición y lo guardado: producto
 * + pares `grupo`/`valor` en orden. Se arma con los pares EXPLÍCITOS (como `huella` en
 * shared) y no con `JSON.stringify` del objeto: JSONB no conserva el orden de las claves y
 * una clave de más cambiaría la firma de una línea que no se tocó.
 */
function firmaDeLinea(l: OrderLineDto): string {
  return JSON.stringify([l.productId, (l.options ?? []).map((o) => [o.grupo, o.valor])]);
}

@Entidad('order')
@Controller('orders')
export class OrdersController {
  constructor(
    private readonly service: OrdersService,
    private readonly deliveryNote: DeliveryNoteService,
  ) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.service.list(user.organizationId);
  }

  // Ruta literal ANTES de ':id' para que no la capture como id='payments'.
  /**
   * ⚠️ El rango va con DTO y pipe: `@Query('from') from?: string` dejaba
   * pasar un dia inventado, y `new Date('2026-02-30')` lo corre al 2 de marzo.
   * La lista salia mal filtrada SIN avisar. Ver `RangoQuerySchema`.
   */
  @Get('payments')
  listPayments(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(RangoQuerySchema)) q: RangoQueryDto,
  ) {
    return this.service.listPayments(
      user.organizationId,
      q.from ?? undefined,
      q.to ?? undefined,
    );
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.get(user.organizationId, id);
  }

  @Permiso('orders.create')
  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(OrderCreateSchema)) dto: OrderCreateDto,
  ) {
    return this.service.create(user.organizationId, dto, user.role);
  }

  @Permiso('orders.update')
  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(OrderUpdateSchema)) dto: OrderUpdateDto,
  ) {
    return this.service.update(user.organizationId, id, dto, user.role);
  }

  @Permiso('orders.delete')
  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.remove(user.organizationId, id);
  }

  @Permiso('orders.payment.create')
  @Post(':id/payments')
  addPayment(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(PaymentCreateSchema)) dto: PaymentCreateDto,
  ) {
    return this.service.addPayment(user.organizationId, id, dto, user.role);
  }

  @Permiso('orders.payment.delete')
  @Delete(':id/payments/:paymentId')
  removePayment(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('paymentId') paymentId: string,
    @Query(new ZodValidationPipe(ConfirmoConciliacionQuerySchema)) q: ConfirmoConciliacionQueryDto,
  ) {
    return this.service.removePayment(user.organizationId, id, paymentId, q.confirmoConciliacion);
  }

  // Cerrar el pedido en bolívares (congela la tasa final). Lo dispara el front al
  // emitir la nota de entrega, con confirmación del usuario.
  @Permiso('orders.settle')
  @Post(':id/settle')
  settle(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.settle(user.organizationId, id);
  }

  @Get(':id/delivery-note.pdf')
  async deliveryNotePdf(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const buffer = await this.deliveryNote.pdf(user.organizationId, id);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="nota-entrega-${id}.pdf"`,
      'Content-Length': buffer.length.toString(),
    });
    res.end(buffer);
  }
}

@Module({
  imports: [ExchangeRatesModule, DocumentsModule, StoreModule],
  controllers: [OrdersController],
  providers: [OrdersService],
  exports: [OrdersService],
})
export class OrdersModule {}
