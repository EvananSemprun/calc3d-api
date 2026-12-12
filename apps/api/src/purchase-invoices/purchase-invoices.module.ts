import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import {
  PurchaseInvoicePaymentSchema,
  creditoTomadoPorFactura,
  evaluarUsoDeSaldo,
  PurchaseInvoiceUpsertSchema,
  PurchaseInvoiceCreateSchema,
  PurchaseInvoiceExtraChargesSchema,
  PurchaseReceiveSchema,
  PurchaseVoidSchema,
  DIAS_PARA_ANULAR_SIN_CONFIRMAR,
  anulacionNecesitaConfirmacion,
  codigoDeCompra,
  invoiceStatus,
  invoiceTotals,
  purchaseCostPerRoll,
  usdDesdeMoneda,
  AbonoRedondeaACeroError,
  type PurchaseInvoicePaymentDto,
  type PurchaseInvoiceUpsertDto,
  type PurchaseInvoiceCreateDto,
  type PurchaseInvoiceExtraChargesDto,
  type PurchaseReceiveDto,
  type PurchaseVoidDto,
  type FacturaConSaldoAFavor,
  type MotivoDeRechazo,
  paqueteDesdeCompraDeInsumo,
  precioDeLineaDeCompra,
  repartirCargoEntreLineas,
  montoDeRecepcion,
  MONTO_MAXIMO_DE_COMPRA,
  MENSAJE_MONTO_DEMASIADO_GRANDE,
  cargoPorUnidad,
  MENSAJE_ENVIO_CON_ALGO_RECIBIDO,
} from '@calc3d/shared';
import { Permiso } from '../permisos/decoradores';
import { CurrentUser, type AuthUser } from '../common/auth-user';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { exigirConfirmacionDeConciliacion } from '../common/conciliacion-guard';
import type { Prisma } from '@prisma/client';
import { ultimaCompraDeInsumo } from '../common/ultima-compra-de-insumo';
import { PrismaService } from '../prisma/prisma.service';
import { ExpensesModule } from '../expenses/expenses.module';
import { ExpensesService } from '../expenses/expenses.service';

const n = (x: unknown) => Number(x);

/**
 * LA PARTE DEL ENVÍO DE CADA LÍNEA, en el orden de las líneas. Una sola cuenta
 * (`repartirCargoEntreLineas`, shared, en Decimal) para el total, la pantalla y
 * la recepción: con dos, la factura y el gasto dirían cosas distintas sobre la
 * misma mercadería. ⚠️ Hasta la revisión del 28/11 el valor de cada línea se
 * calculaba acá en coma flotante y el desempate del resto podía caer en otra
 * línea que la de `invoiceTotals`.
 */
const cargosDeLineas = (
  lineas: { quantity: number; unitPrice: unknown }[],
  cargo: unknown,
): number[] =>
  repartirCargoEntreLineas(
    lineas.map((l) => ({ quantity: l.quantity, unitPrice: n(l.unitPrice) })),
    cargo == null ? 0 : n(cargo),
  );

/** Las columnas del envío de una factura, como se guardan. Todo `null` = sin envío. */
interface CargoGuardado {
  extraCharges: number | null;
  extraChargesForeign: number | null;
  extraChargesRate: number | null;
  extraChargesCurrencyCode: string | null;
  extraChargesCurrencyLabel: string | null;
}
const SIN_CARGO: CargoGuardado = {
  extraCharges: null,
  extraChargesForeign: null,
  extraChargesRate: null,
  extraChargesCurrencyCode: null,
  extraChargesCurrencyLabel: null,
};

/** Lo que se trae siempre: sin las líneas y los abonos no hay cuentas. */
const incluir = {
  supplier: { select: { id: true, name: true } },
  lines: {
    /**
     * ⚠️ **EN UN ORDEN ESTABLE, y no es cosmético.** El resto del redondeo del
     * envío va, a igualdad de valor, a la PRIMERA línea; sin `orderBy`, cuál es
     * «la primera» lo decide Postgres y puede cambiar entre dos lecturas (la de
     * la pantalla y la de recibir). El id (cuid) sigue el orden de carga.
     */
    orderBy: { id: 'asc' },
    include: {
      material: { select: { id: true, name: true } },
      printer: { select: { id: true, name: true } },
      component: { select: { id: true, name: true } },
      /**
       * LAS RECEPCIONES DE LA LÍNEA.
       *
       * ⚠️ **Una recepción no tiene tabla propia: su registro ES el gasto** que
       * nace al recibir. Ahí están su cantidad y su monto, o sea **lo que de
       * verdad te cobraron**. Guardar el precio otra vez al lado sería una
       * segunda verdad sobre la misma entrega, y el día que una de las dos
       * cambie la factura y el gasto dirían cosas distintas de la misma compra.
       * Por eso no hubo migración en la fase 2: el dato ya estaba guardado, lo
       * que faltaba era mirarlo.
       *
       * En orden ASCENDENTE: la primera entrega primero, como la leería
       * cualquiera. Deshacer, en cambio, busca la ÚLTIMA y usa su propio
       * `orderBy` descendente.
       */
      expenses: {
        select: { id: true, date: true, quantity: true, amount: true },
        // El `as` no es decorativo: el `as const` de abajo volvería `readonly`
        // a este arreglo y Prisma pide uno mutable en `orderBy`.
        orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] as Array<
          { date: 'asc' } | { createdAt: 'asc' }
        >,
      },
    },
  },
  payments: {
    orderBy: { date: 'asc' },
    include: { counterparty: { select: { id: true, name: true } } },
  },
} as const;

type FacturaCruda = Awaited<ReturnType<PurchaseInvoicesService['todas']>>[number];

/**
 * FACTURAS Y ENCARGOS DE COMPRA de filamento e impresoras.
 *
 * ⚠️ **Los abonos son la PLATA; la recepción es la MERCADERÍA.** Acá vive la
 * primera mitad: cargar lo pedido y abonarlo. Caja cuenta los abonos (ver
 * `cash.service.ts`); el gasto nace al recibir, y nace marcado para que su
 * plata no se cuente dos veces.
 */
@Injectable()
export class PurchaseInvoicesService {
  constructor(
    private readonly prisma: PrismaService,
    /** Para que el precio del rollo salga de la MISMA regla que una compra directa. */
    private readonly expenses: ExpensesService,
  ) {}

  private todas(organizationId: string) {
    return this.prisma.purchaseInvoice.findMany({
      where: { organizationId },
      include: incluir,
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
    });
  }

  /**
   * La factura como la ve la pantalla: con sus cuentas DERIVADAS.
   *
   * Nada de esto se guarda. Un total almacenado se desincroniza de sus partes
   * el día que alguien corrige una línea.
   */
  private serializar(f: FacturaCruda, creditoTomado = 0) {
    const cargos = cargosDeLineas(f.lines, f.extraCharges);
    const lines = f.lines.map((l, i) => ({
      id: l.id,
      materialId: l.materialId,
      materialName: l.material?.name ?? null,
      printerId: l.printerId,
      printerName: l.printer?.name ?? null,
      componentId: l.componentId,
      componentName: l.component?.name ?? null,
      nombreNuevo: l.nombreNuevo,
      /** Qué ficha va a nacer al recibir: la pantalla lo necesita para decirlo. */
      nuevoTipo: l.nuevoTipo,
      nuevaMarca: l.nuevaMarca,
      nuevoTipoFilamento: l.nuevoTipoFilamento,
      nuevoColor: l.nuevoColor,
      quantity: l.quantity,
      /** El NETO por unidad: lo que cuesta y lo que entra al inventario. */
      unitPrice: n(l.unitPrice),
      /** Lista y descuento, solo para mostrarlos (`null` = sin descuento). */
      listPrice: l.listPrice == null ? null : n(l.listPrice),
      discountType: l.discountType ?? null,
      discountValue: l.discountValue == null ? null : n(l.discountValue),
      /**
       * LA PARTE DEL ENVÍO POR UNIDAD de esta línea (0 sin envío). Las
       * recepciones ya la traen adentro de su precio: la pantalla la necesita
       * para no confundir el envío con un precio distinto del proveedor.
       */
      cargoPorUnidad: cargoPorUnidad(cargos[i], l.quantity),
      /** Recarga o con carrete, como lo dijo el proveedor. */
      isRefill: l.isRefill,
      received: l.received,
      /** Lo que falta llegar de ESTA línea. */
      porRecibir: Math.max(l.quantity - l.received, 0),
      /**
       * CADA ENTREGA, CON EL PRECIO QUE TE COBRARON.
       *
       * ⚠️ El precio por unidad se deriva con **`purchaseCostPerRoll`**, la
       * misma función que fija el precio de cotización del rollo. Dividir acá a
       * mano sería una segunda cuenta para la misma pregunta ("¿a cuánto salió
       * la unidad?") y el día que una redondee distinto, la factura y la
       * calculadora no coincidirían.
       *
       * ⚠️ La pantalla necesita esto para **avisar** cuando el precio informado
       * difiere del pedido: cambia el total de la factura, y un total que se
       * mueve sin decir por qué miente de la peor manera, la que no se nota.
       */
      recepciones: l.expenses.map((e) => ({
        id: e.id,
        date: e.date.toISOString(),
        quantity: e.quantity ?? 0,
        unitPrice: purchaseCostPerRoll(n(e.amount), e.quantity ?? 0),
      })),
    }));
    const payments = f.payments.map((p) => ({
      id: p.id,
      date: p.date.toISOString(),
      amount: n(p.amount),
      // ⚠️ Se devuelve lo CONGELADO tal cual está guardado: la tasa de ese día,
      // jamás la de hoy. `null` = se pagó en USD (o es anterior a esto).
      rate: p.rate == null ? null : n(p.rate),
      currencyCode: p.currencyCode ?? null,
      currencyLabel: p.currencyLabel ?? null,
      amountForeign: p.amountForeign == null ? null : n(p.amountForeign),
      refundable: p.refundable ?? true,
      counterpartyId: p.counterpartyId,
      counterparty: p.counterparty,
      accountId: p.accountId,
      note: p.note,
      /** De qué factura salió el saldo a favor que lo financió. */
      tomadoDeFacturaId: p.tomadoDeFacturaId,
      voidedAt: p.voidedAt?.toISOString() ?? null,
      voidReason: p.voidReason,
      /** CUÁNDO SE CARGÓ, no la fecha del documento: de acá sale el plazo de anulación. */
      createdAt: p.createdAt?.toISOString() ?? null,
    }));

    // ⚠️ **El total ya NO es `Σ cantidad × precio pedido`.** Cada línea viaja con
    // sus recepciones, así que lo ya recibido vale lo que COSTÓ y lo que falta
    // sigue valiendo lo que PEDISTE. `received` sigue siendo la única definición
    // de cuántos llegaron: el motor recorta las recepciones contra él.
    const totals = invoiceTotals(
      lines.map((l) => ({
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        received: l.received,
        recepciones: l.recepciones,
      })),
      payments.map((p) => ({ amount: p.amount, voided: p.voidedAt != null })),
      creditoTomado,
      // ⚠️ El envío entra al total y al saldo. Lo recibido ya lo trae en el
      // monto de cada recepción, así que no se cuenta dos veces.
      f.extraCharges == null ? 0 : n(f.extraCharges),
    );

    return {
      id: f.id,
      code: f.code,
      date: f.date.toISOString(),
      expectedAt: f.expectedAt?.toISOString() ?? null,
      reference: f.reference,
      notes: f.notes,
      supplier: f.supplier,
      voidedAt: f.voidedAt?.toISOString() ?? null,
      voidReason: f.voidReason,
      /**
       * CUÁNDO SE CARGÓ. No es `date`, que es la fecha del DOCUMENTO: el panel
       * necesita ésta para saber si anular pide la confirmación extra, y
       * contar por la del documento haría que una compra cargada hoy con fecha
       * vieja naciera fuera de plazo.
       */
      createdAt: f.createdAt?.toISOString() ?? null,
      source: f.source,
      /**
       * EL ENVÍO / OTROS CARGOS, como se fijó: el USD (el que manda) y, si se
       * pagó en otra moneda, lo pagado en ella y la tasa CONGELADA de ese día.
       */
      extraCharges: f.extraCharges == null ? null : n(f.extraCharges),
      extraChargesForeign: f.extraChargesForeign == null ? null : n(f.extraChargesForeign),
      extraChargesRate: f.extraChargesRate == null ? null : n(f.extraChargesRate),
      extraChargesCurrencyCode: f.extraChargesCurrencyCode ?? null,
      extraChargesCurrencyLabel: f.extraChargesCurrencyLabel ?? null,
      lines,
      payments,
      ...totals,
      status: invoiceStatus(totals),
    };
  }

  /**
   * CUÁNTO SE TOMÓ DEL SALDO A FAVOR DE CADA FACTURA, por id de factura.
   *
   * Es la mitad "aplicado" de la derivación `Σ pagado de más − Σ aplicado`. Son
   * abonos de **otras** facturas, así que `invoiceTotals` no puede verlos solo:
   * se los pasa quien llama.
   *
   * ⚠️ Los filtros del `where` son reglas, no optimizaciones:
   * - `organizationId`: el saldo a favor de otro negocio no existe para este.
   * - `tomadoDeFacturaId: { not: null }`: un abono de plata de verdad no toma
   *   saldo de nadie.
   * - `invoice: { voidedAt: null }`: anular la factura de **destino** devuelve el
   *   saldo. Sus abonos dejan de contar en Caja y en Deuda, así que ese saldo no
   *   se gastó — es el mismo `where` que usa `cash.service.ts`.
   *
   * ⚠️ **Lo ANULADO no se filtra acá: viaja y lo decide el motor.** Es la misma
   * regla que `invoiceTotals` aplica a `pagado` (`p.voided`), y tiene que vivir
   * en UN solo lado: filtrándolo también en el `where`, la guarda del motor
   * quedaba sin efecto —la verificación por mutación lo destapó: borrarla no
   * tumbaba un solo test— y eso es peor que no tenerla, porque parece puesta.
   */
  private async creditosTomados(organizationId: string) {
    const abonos = await this.prisma.purchaseInvoicePayment.findMany({
      where: {
        organizationId,
        tomadoDeFacturaId: { not: null },
        invoice: { voidedAt: null },
      },
      select: { amount: true, tomadoDeFacturaId: true, voidedAt: true },
    });
    return creditoTomadoPorFactura(
      abonos.map((a) => ({
        amount: n(a.amount),
        tomadoDeFacturaId: a.tomadoDeFacturaId,
        voided: a.voidedAt != null,
      })),
    );
  }

  async list(organizationId: string) {
    const [facturas, tomado] = await Promise.all([
      this.todas(organizationId),
      this.creditosTomados(organizationId),
    ]);
    return facturas.map((f) => this.serializar(f, tomado[f.id] ?? 0));
  }

  async get(organizationId: string, id: string) {
    const [f, tomado] = await Promise.all([
      this.mia(organizationId, id),
      this.creditosTomados(organizationId),
    ]);
    return this.serializar(f, tomado[f.id] ?? 0);
  }

  private async mia(organizationId: string, id: string, db: Prisma.TransactionClient = this.prisma) {
    const f = await db.purchaseInvoice.findFirst({
      where: { id, organizationId },
      include: incluir,
    });
    if (!f) throw new NotFoundException('No existe esa factura');
    return f;
  }

  /**
   * EL CANDADO DE LA FACTURA: `SELECT … FOR UPDATE` sobre su fila, dentro de la
   * transacción que llama.
   *
   * ⚠️ **Fijar el envío y recibir se excluyen por acá.** La regla «el envío solo
   * se fija con nada recibido» y «recibir reparte el envío que hay» leen las dos
   * el mismo par (envío, recibido). Sin candado, cada una puede leer antes de
   * que la otra escriba: el envío queda fijado sobre mercadería que ya entró sin
   * él, o la recepción se cobra sin el envío recién fijado. Con el candado, la
   * segunda espera a que la primera confirme y **lee después** lo que ésta dejó
   * (en READ COMMITTED cada sentencia ve lo confirmado antes de empezar).
   */
  private async bloquearFactura(tx: Prisma.TransactionClient, organizationId: string, id: string) {
    await tx.$queryRaw`SELECT id FROM "PurchaseInvoice" WHERE id = ${id} AND "organizationId" = ${organizationId} FOR UPDATE`;
  }

  /**
   * Las fichas y el proveedor viajan en el body: **se validan contra la
   * organización**. Sin esto, el id de otro negocio ataría la factura a su
   * contacto o a su filamento, y el nombre ajeno saldría a la vista.
   */
  private async validarReferencias(organizationId: string, dto: PurchaseInvoiceUpsertDto) {
    if (dto.supplierId) {
      const prov = await this.prisma.client.findFirst({
        where: { id: dto.supplierId, organizationId, type: 'SUPPLIER' },
      });
      if (!prov) throw new NotFoundException('No existe ese proveedor');
    }
    for (const l of dto.lines) {
      if (l.materialId) {
        const m = await this.prisma.material.findFirst({ where: { id: l.materialId, organizationId } });
        if (!m) throw new NotFoundException('No existe ese filamento');
      }
      if (l.printerId) {
        const p = await this.prisma.printer.findFirst({ where: { id: l.printerId, organizationId } });
        if (!p) throw new NotFoundException('No existe esa impresora');
      }
      // ⚠️ Por ORGANIZACIÓN, igual que las otras dos: con el id de otro negocio
      // la factura quedaría pidiendo el insumo de un tercero, y su nombre
      // saldría impreso en la pantalla de Compras.
      if (l.componentId) {
        const c = await this.prisma.component.findFirst({ where: { id: l.componentId, organizationId } });
        if (!c) throw new NotFoundException('No existe ese insumo');
      }
    }
  }

  private datosDeLinea(dto: PurchaseInvoiceUpsertDto) {
    return dto.lines.map((l) => ({
      materialId: l.materialId || null,
      printerId: l.printerId || null,
      componentId: l.componentId || null,
      nombreNuevo: l.nombreNuevo || null,
      /** El schema ya garantiza que viene con `nombreNuevo` y solo con él. */
      nuevoTipo: l.nuevoTipo || null,
      // Lo que va a SER la ficha. El schema exige el tipo para un filamento
      // nuevo y prohíbe los tres en una línea del catálogo.
      nuevaMarca: l.nuevaMarca || null,
      nuevoTipoFilamento: l.nuevoTipoFilamento || null,
      nuevoColor: l.nuevoColor || null,
      quantity: l.quantity,
      // ⚠️ EL NETO LO CALCULA EL SERVIDOR: con precio de lista, el `unitPrice`
      // que mande el cliente se ignora (regla anti-exploit del precio del lado
      // del cliente). Sin descuento, los tres van en null y el precio es el de
      // siempre.
      ...precioDeLineaDeCompra(l),
      // ⚠️ `?? null` y no `|| null`: `false` ("con carrete") es un dato tan
      // verdadero como `true`, y con `||` se guardaría como "no se registró".
      isRefill: l.isRefill ?? null,
    }));
  }

/**
   * EL CÓDIGO PROPIO de la compra: el mayor de la organización + 1. Mismo
   * patrón que `Order.code`.
   *
   * ⚠️ El mayor + 1, **no** "cuántas hay": con una compra borrada, contar
   * daría un código ya usado y el UNIQUE de la base rechazaría el alta.
   */
  private async siguienteCodigo(organizationId: string): Promise<number> {
    const ultima = await this.prisma.purchaseInvoice.findFirst({
      where: { organizationId },
      orderBy: { code: 'desc' },
      select: { code: true },
    });
    return (ultima?.code ?? 0) + 1;
  }

  /**
   * La misma factura del mismo proveedor no se carga dos veces.
   *
   * ⚠️ **"Sin número" no es un número repetido.** Varias compras pueden no
   * traer papel; si chocaran, la segunda compra sin recibo sería incargable.
   * Por eso un `reference` vacío no se chequea (y el UNIQUE de la base tampoco
   * lo alcanza: Postgres trata los NULL como distintos).
   *
   * ⚠️ Al CORREGIR, la factura se encuentra a sí misma con su propio número:
   * `exceptoId` la saca de la búsqueda. Sin eso, dejarle el número quieto
   * volvería la factura incorregible.
   *
   * La base tiene el UNIQUE que lo garantiza de verdad; esto existe para dar
   * un aviso que diga CUÁL es la compra que ya tenía ese número.
   */
  private async numeroDelProveedorLibre(
    organizationId: string,
    dto: PurchaseInvoiceUpsertDto,
    exceptoId?: string,
  ): Promise<void> {
    const reference = dto.reference || null;
    const supplierId = dto.supplierId || null;
    if (!reference || !supplierId) return;

    const ya = await this.prisma.purchaseInvoice.findFirst({
      where: { organizationId, supplierId, reference, ...(exceptoId && { id: { not: exceptoId } }) },
      select: { code: true, date: true },
    });
    if (!ya) return;
    throw new BadRequestException(
      `Ese proveedor ya tiene la factura "${reference}": es la compra ${codigoDeCompra(ya.code)}, del ${ya.date.toISOString().slice(0, 10)}. Si es otra compra distinta, cámbiale el número; si es la misma, corrígela en vez de cargarla de nuevo.`,
    );
  }

  async create(organizationId: string, dto: PurchaseInvoiceCreateDto) {
    await this.validarReferencias(organizationId, dto);
    await this.numeroDelProveedorLibre(organizationId, dto);
    const cargo = await this.resolverCargo(organizationId, dto);
    const lineas = this.datosDeLinea(dto);
    this.exigirValorParaElCargo(lineas, cargo.extraCharges);
    const f = await this.prisma.purchaseInvoice.create({
      data: {
        organizationId,
        code: await this.siguienteCodigo(organizationId),
        date: new Date(dto.date),
        expectedAt: dto.expectedAt ? new Date(dto.expectedAt) : null,
        supplierId: dto.supplierId || null,
        reference: dto.reference || null,
        notes: dto.notes || null,
        ...cargo,
        lines: { create: lineas },
      },
      include: incluir,
    });
    return this.serializar(f);
  }

  /**
   * Corregir la factura. Las líneas se reemplazan enteras.
   *
   * ⚠️ **Una línea con algo recibido NO se puede borrar ni reemplazar**: su
   * recepción ya creó un gasto y movió el inventario. Rehacerla dejaría ese
   * gasto apuntando a una línea que ya no existe, y el `ON DELETE SET NULL`
   * lo volvería un gasto normal — que SÍ mueve la caja. Doble carga por la
   * puerta de atrás.
   */
  async update(organizationId: string, id: string, dto: PurchaseInvoiceUpsertDto) {
    // Lectura temprana: el 400 rápido, sin abrir una transacción.
    this.exigirCorregible(await this.mia(organizationId, id));
    await this.validarReferencias(organizationId, dto);
    await this.numeroDelProveedorLibre(organizationId, dto, id);
    const lineas = this.datosDeLinea(dto);

    const f = await this.prisma.$transaction(async (tx) => {
      /**
       * ⚠️ **La regla se vuelve a mirar DETRÁS DEL CANDADO**, el mismo que toman
       * `receive` y `fijarCargo`. Entre la lectura de arriba y el borrado de las
       * líneas, otra petición pudo recibir (y rehacerlas dejaría ese gasto
       * colgando) o fijar el envío (y las líneas nuevas podrían valer $0).
       */
      await this.bloquearFactura(tx, organizationId, id);
      const actual = await this.mia(organizationId, id, tx);
      this.exigirCorregible(actual);
      // ⚠️ El envío NO viaja al corregir (tiene su propia puerta), pero se sigue
      // repartiendo sobre las líneas nuevas: si ya no valen nada, no hay con qué.
      this.exigirValorParaElCargo(lineas, actual.extraCharges == null ? null : n(actual.extraCharges));
      await tx.purchaseInvoiceLine.deleteMany({ where: { invoiceId: id } });
      return tx.purchaseInvoice.update({
        where: { id },
        data: {
          date: new Date(dto.date),
          expectedAt: dto.expectedAt ? new Date(dto.expectedAt) : null,
          supplierId: dto.supplierId || null,
          reference: dto.reference || null,
          notes: dto.notes || null,
          lines: { create: lineas },
        },
        include: incluir,
      });
    });
    return this.serializar(f);
  }

  /** Anulada o con algo recibido, la factura no se corrige (ver `update`). */
  private exigirCorregible(f: { voidedAt: Date | null; lines: { received: number }[] }) {
    if (f.voidedAt) throw new BadRequestException('La factura está anulada');
    const recibidas = f.lines.filter((l) => l.received > 0);
    if (recibidas.length) {
      throw new BadRequestException(
        `Ya recibiste ${recibidas.length} línea(s) de esta factura: corregir las líneas dejaría esas compras colgando. Deshaz esas recepciones ("Deshacer recepción", en cada línea) y después corrígela.`,
      );
    }
  }

  // ---------- envío / otros cargos ----------

  /**
   * FIJAR (o quitar) EL ENVÍO de una factura: `PUT /purchase-invoices/:id/extra-charges`.
   *
   * ⚠️ **Solo mientras NO se haya recibido nada** (decisión del dueño). El envío
   * se reparte en el costo de cada recepción; si ya entró mercadería, repartirlo
   * después obligaría a recalcular el costo de lo que ya está en el inventario
   * (y en parte ya se usó). Por eso es un **409** que dice qué hacer: anotarlo
   * como un gasto aparte. Vale también para QUITARLO: ese envío ya está adentro
   * de lo que entró.
   *
   * Es la ÚNICA puerta para cambiarlo: corregir la factura no lo lleva. Así la
   * regla vive en un solo lugar.
   */
  async fijarCargo(organizationId: string, id: string, dto: PurchaseInvoiceExtraChargesDto) {
    const f = await this.mia(organizationId, id);
    if (f.voidedAt) throw new BadRequestException('La factura está anulada');
    if (f.lines.some((l) => l.received > 0)) {
      // El MISMO texto con el que el panel apaga el campo (shared).
      throw new ConflictException(MENSAJE_ENVIO_CON_ALGO_RECIBIDO);
    }
    const cargo = await this.resolverCargo(organizationId, dto);
    this.exigirValorParaElCargo(f.lines, cargo.extraCharges);
    /**
     * ⚠️ **La regla se vuelve a mirar AL ESCRIBIR**, no solo en la lectura de
     * arriba (que sirve para dar el 409 rápido). Entre leer y escribir, otra
     * petición pudo recibir: por eso la escritura es CONDICIONAL —solo si
     * ninguna línea tiene algo recibido y la factura sigue sin anular— y va
     * detrás del candado de la factura, el mismo que toma `receive`.
     */
    await this.prisma.$transaction(async (tx) => {
      await this.bloquearFactura(tx, organizationId, id);
      const { count } = await tx.purchaseInvoice.updateMany({
        where: { id, organizationId, voidedAt: null, lines: { none: { received: { gt: 0 } } } },
        data: cargo,
      });
      if (count === 0) throw new ConflictException(MENSAJE_ENVIO_CON_ALGO_RECIBIDO);
    });
    return this.get(organizationId, id);
  }

  /**
   * EL ENVÍO EN USD, calculado acá. Mismo criterio que `montoDelAbono`: con el
   * par foráneo, el USD que mande el cliente se DESCARTA y sale de lo pagado ÷
   * la tasa VIGENTE de ese nombre (la más nueva de esta organización). La tasa
   * queda congelada: no se recalcula al leer. Un envío en 0 es «sin envío».
   */
  private async resolverCargo(
    organizationId: string,
    dto: PurchaseInvoiceExtraChargesDto,
  ): Promise<CargoGuardado> {
    if (dto.extraChargesCurrencyLabel == null || dto.extraChargesForeign == null) {
      const usd = dto.extraCharges ?? 0;
      return usd > 0 ? { ...SIN_CARGO, extraCharges: usd } : SIN_CARGO;
    }
    const tasa = await this.tasaVigente(organizationId, dto.extraChargesCurrencyLabel);
    const rate = n(tasa.rate);
    let usd: number;
    try {
      usd = usdDesdeMoneda(dto.extraChargesForeign, rate);
    } catch (e) {
      if (e instanceof AbonoRedondeaACeroError) {
        throw new BadRequestException(
          `El envío pagado en "${dto.extraChargesCurrencyLabel}" no llega ni a un centavo de dólar a esa tasa. Revisa el monto que escribiste.`,
        );
      }
      throw e;
    }
    // ⚠️ Lo pagado en la moneda entra en su columna (lo frena el schema), pero
    // el USD que sale de él puede no entrar en la suya: a una tasa baja, un 400
    // que lo diga y no un 500 de la base.
    if (usd > MONTO_MAXIMO_DE_COMPRA) {
      throw new BadRequestException(`${MENSAJE_MONTO_DEMASIADO_GRANDE} (el envío daría ${usd} USD).`);
    }
    return {
      extraCharges: usd,
      extraChargesForeign: dto.extraChargesForeign,
      extraChargesRate: rate,
      extraChargesCurrencyCode: tasa.currencyCode,
      extraChargesCurrencyLabel: tasa.label,
    };
  }

  /**
   * Un envío se reparte por lo que vale cada línea: sobre una factura que vale
   * $0 no hay con qué repartirlo (400). Sin esto, el motor lo cargaría entero en
   * la primera línea, que es un respaldo, no una regla.
   */
  private exigirValorParaElCargo(
    lineas: { quantity: number; unitPrice: unknown }[],
    cargo: number | null,
  ) {
    if (!cargo || cargo <= 0) return;
    const valor = lineas.reduce((s, l) => s + Math.max(l.quantity, 0) * Math.max(n(l.unitPrice), 0), 0);
    if (valor > 0) return;
    throw new BadRequestException(
      'La factura vale $0, así que el envío no tiene sobre qué repartirse. Pon el precio de las líneas o anota el envío como un gasto aparte.',
    );
  }

  /**
   * Anular, no borrar: una factura con abonos movió plata de verdad y su
   * historial tiene que seguir siendo legible. Anularla saca sus abonos de la
   * caja (ver el `where` de `cash.service.ts`).
   */
  /**
   * EL CANDADO BLANDO DE LA ANULACIÓN (2026-11-07).
   *
   * Pasados 3 días desde que se CARGÓ, anular pide un segundo sí. No se
   * impide: se exige decirlo. El plazo y el "desde cuándo" los decide
   * `anulacionNecesitaConfirmacion` (shared), no este archivo — si la regla se
   * escribiera acá, el panel tendría que adivinarla para saber cuándo mostrar
   * la advertencia y las dos definiciones se separarían.
   *
   * ⚠️ Va en el SERVIDOR y no solo en el botón: un candado dibujado no es un
   * candado, y esto revierte plata ya contada.
   */
  private exigirConfirmacion(cargadoEl: Date | undefined, dto: PurchaseVoidDto, que: string) {
    if (!anulacionNecesitaConfirmacion(cargadoEl ?? '', new Date())) return;
    if (dto.confirmoFueraDePlazo) return;
    const ms = cargadoEl instanceof Date ? cargadoEl.getTime() : Number.NaN;
    const dias = Number.isFinite(ms) ? Math.floor((Date.now() - ms) / 86_400_000) : null;
    throw new BadRequestException(
      `${que} ${dias == null ? 'no se cargó hoy' : `se cargó hace ${dias} días`}. Pasados ${DIAS_PARA_ANULAR_SIN_CONFIRMAR}, anular pide una confirmación extra: vuelve a intentarlo confirmando.`,
    );
  }

  async void(organizationId: string, id: string, dto: PurchaseVoidDto) {
    const f = await this.mia(organizationId, id);
    if (f.voidedAt) throw new BadRequestException('Esa factura ya estaba anulada');
    const recibidas = f.lines.filter((l) => l.received > 0);
    if (recibidas.length) {
      // ⚠️ Este mensaje mandaba a "Compras de filamento", que es una puerta
      // CERRADA: un gasto nacido de una factura no se toca desde ahí. Un
      // mensaje que manda a una puerta cerrada es peor que no tener mensaje.
      throw new BadRequestException(
        `Esta factura tiene ${recibidas.length} línea(s) con mercadería recibida. Deshaz esas recepciones ("Deshacer recepción", en cada línea) y después anúlala.`,
      );
    }
    this.exigirConfirmacion(f.createdAt, dto, 'Esta factura');
    // Anular la factura saca de la caja sus abonos vigentes (cada uno en su
    // fecha). Los tomados de un saldo a favor no mueven la caja: no cuentan.
    await exigirConfirmacionDeConciliacion(
      this.prisma,
      organizationId,
      f.payments.filter((p) => !p.voidedAt && !p.tomadoDeFacturaId).map((p) => p.date),
      dto.confirmoConciliacion,
    );
    await this.prisma.purchaseInvoice.update({
      where: { id },
      data: { voidedAt: new Date(), voidReason: dto.reason },
    });
    return this.get(organizationId, id);
  }

  /** Borrar solo una factura SIN historial: sin abonos y sin nada recibido. */
  async remove(organizationId: string, id: string) {
    const f = await this.mia(organizationId, id);
    if (f.payments.length) {
      throw new BadRequestException('Tiene abonos: anúlala en vez de borrarla.');
    }
    if (f.lines.some((l) => l.received > 0)) {
      throw new BadRequestException(
        'Tiene mercadería recibida: deshaz esas recepciones ("Deshacer recepción", en cada línea) y después bórrala.',
      );
    }
    await this.prisma.purchaseInvoice.delete({ where: { id } });
    return { ok: true };
  }

  // ---------- abonos ----------

  async addPayment(organizationId: string, id: string, dto: PurchaseInvoicePaymentDto) {
    const f = await this.mia(organizationId, id);
    if (f.voidedAt) throw new BadRequestException('La factura está anulada');
    // El abono mueve la caja en `dto.date`. Un abono tomado de saldo a favor NO
    // la mueve (esa plata ya salió al pagar de más): no hay nada que invalidar.
    if (!dto.tomadoDeFacturaId) {
      await exigirConfirmacionDeConciliacion(this.prisma, organizationId, [dto.date], dto.confirmoConciliacion);
    }

    if (dto.counterpartyId) {
      const cp = await this.prisma.counterparty.findFirst({
        where: { id: dto.counterpartyId, organizationId },
      });
      if (!cp) throw new NotFoundException('No existe esa contraparte');
    }
    if (dto.accountId) {
      const cuenta = await this.prisma.cashAccount.findFirst({
        where: { id: dto.accountId, organizationId },
      });
      if (!cuenta) throw new NotFoundException('No existe esa cuenta');
    }

    const pago = await this.montoDelAbono(organizationId, dto);

    if (dto.tomadoDeFacturaId) {
      await this.validarSaldoAFavor(organizationId, f, dto.tomadoDeFacturaId, pago.amount);
    }

    await this.prisma.purchaseInvoicePayment.create({
      data: {
        invoiceId: id,
        organizationId,
        date: new Date(dto.date),
        amount: pago.amount,
        // La moneda y la tasa congeladas (todo null si se pagó en USD).
        rate: pago.rate,
        currencyCode: pago.currencyCode,
        currencyLabel: pago.currencyLabel,
        amountForeign: pago.amountForeign,
        // ⚠️ Solo significa algo si lo puso una contraparte con plata de verdad.
        // Sin contraparte, o tomado del saldo a favor, no hay nada que devolver:
        // se guarda el default `true` en vez de un `false` huérfano que la
        // lectura futura (abono de bolsillo -> obligación) heredaría.
        refundable: dto.counterpartyId && !dto.tomadoDeFacturaId ? (dto.refundable ?? true) : true,
        counterpartyId: dto.counterpartyId || null,
        accountId: dto.accountId || null,
        note: dto.note || null,
        // ⚠️ De qué factura sale el saldo. **Este abono no mueve la caja**: esa
        // plata ya salió al pagar de más (ver `fromCredit` en `cash.ts`).
        tomadoDeFacturaId: dto.tomadoDeFacturaId || null,
      },
    });
    return this.get(organizationId, id);
  }

  /**
   * EL MONTO EN USD DEL ABONO, calculado acá.
   *
   * ⚠️ Con el par foráneo presente, el `amount` que mande el cliente se
   * DESCARTA: sale de `amountForeign ÷ tasa`, con la tasa **vigente** de ese
   * label. `ExchangeRate` es un historial, así que la vigente es la fila más
   * NUEVA de esa etiqueta (no cualquiera), y se busca en esta organización.
   * Una vez guardada, la tasa no se recalcula nunca al leer.
   */
  private async montoDelAbono(organizationId: string, dto: PurchaseInvoicePaymentDto) {
    if (dto.currencyLabel == null || dto.amountForeign == null) {
      return {
        amount: dto.amount as number,
        rate: null,
        currencyCode: null,
        currencyLabel: null,
        amountForeign: null,
      };
    }
    const tasa = await this.tasaVigente(organizationId, dto.currencyLabel);
    const rate = n(tasa.rate);
    // ⚠️ La decisión ('no llega a un centavo') es del motor
    // (`AbonoRedondeaACeroError`), la misma para los abonos de pedido; acá solo
    // se escribe el mensaje, que necesita el nombre de la tasa y dice qué
    // hacer. Sin la traducción saldría como 500.
    let amount: number;
    try {
      amount = usdDesdeMoneda(dto.amountForeign, rate);
    } catch (e) {
      if (e instanceof AbonoRedondeaACeroError) {
        throw new BadRequestException(
          `Lo pagado en "${dto.currencyLabel}" no llega ni a un centavo de dólar a esa tasa, así que no bajaría el saldo. Revisa el monto que escribiste.`,
        );
      }
      throw e;
    }
    return {
      amount,
      rate,
      currencyCode: tasa.currencyCode,
      currencyLabel: tasa.label,
      amountForeign: dto.amountForeign,
    };
  }

  /**
   * LA TASA VIGENTE de un nombre: la fila MÁS NUEVA de esa etiqueta, de ESTA
   * organización (`ExchangeRate` es un historial). La usan el abono y el envío:
   * con dos consultas, los dos podrían convertir con tasas distintas.
   */
  private async tasaVigente(organizationId: string, label: string) {
    const tasa = await this.prisma.exchangeRate.findFirst({
      where: { organizationId, label },
      orderBy: { createdAt: 'desc' },
    });
    if (!tasa) {
      throw new BadRequestException(
        `No existe la tasa "${label}". Cárgala en Configuración → Moneda y vuelve a intentar.`,
      );
    }
    return tasa;
  }

  /**
   * ¿SE PUEDE TOMAR ESE SALDO A FAVOR? Si no, corta **antes de escribir**.
   *
   * ⚠️ **La pertenencia se cierra por CONSTRUCCIÓN.** La lista que se le pasa al
   * motor es `list(organizationId)`: ser miembro de ella ES la autorización.
   * Buscar la factura de origen por id contra la base reabriría el IDOR —ese
   * camino no sabe de qué negocio es ni de qué proveedor— y es el mismo cierre
   * que usa `applyPayment` con su obligación destino.
   *
   * ⚠️ El motor devuelve el motivo y **no lanza**; el mensaje se escribe acá,
   * porque necesita la plata formateada y tiene que decir **qué hacer**. Un
   * mensaje que no dice cuánto hay deja al dueño probando montos a ciegas.
   */
  private async validarSaldoAFavor(
    organizationId: string,
    destino: FacturaCruda,
    origenId: string,
    monto: number,
  ) {
    const facturas = await this.list(organizationId);
    const paraElMotor: FacturaConSaldoAFavor[] = facturas.map((f) => ({
      id: f.id,
      supplierId: f.supplier?.id ?? null,
      supplierName: f.supplier?.name ?? null,
      voidedAt: f.voidedAt,
      aFavor: f.aFavor,
      aFavorDisponible: f.aFavorDisponible,
    }));

    const { rechazo, disponible } = evaluarUsoDeSaldo(
      paraElMotor,
      { id: destino.id, supplierId: destino.supplierId },
      origenId,
      monto,
    );
    if (!rechazo) return;

    // Una factura que no está en la lista de esta organización simplemente no
    // existe acá: 404, igual que un proveedor o una ficha de otro negocio.
    if (rechazo === 'ORIGEN_DESCONOCIDO') throw new NotFoundException('No existe esa factura');

    const mensajes: Record<Exclude<MotivoDeRechazo, 'ORIGEN_DESCONOCIDO'>, string> = {
      MISMA_FACTURA:
        'Una factura no se paga con su propio saldo a favor: ese sobrepago ya es de ella. Elige otra factura del mismo proveedor.',
      ORIGEN_ANULADO: 'Esa factura está anulada, así que su saldo a favor ya no existe.',
      SIN_PROVEEDOR:
        'Para usar un saldo a favor las dos facturas necesitan el proveedor anotado: sin nombre no hay cómo saber que es la misma persona. Anótalo y vuelve a intentar.',
      OTRO_PROVEEDOR:
        'Ese saldo a favor es de otro proveedor: lo que te debe uno no le sirve al otro.',
      SIN_SALDO: `Esa factura tiene ${disponible.toFixed(2)} de saldo a favor y estás usando ${monto.toFixed(2)}. Baja el monto o abónalo con plata.`,
    };
    throw new BadRequestException(mensajes[rechazo]);
  }

  // ---------- recepción ----------

  /**
   * LLEGÓ LA MERCADERÍA (entera o parte).
   *
   * Crea el gasto —marcado con la línea, para que **su plata no se cuente dos
   * veces**— sube lo recibido y deja que el precio del rollo lo recalcule la
   * misma regla que usa una compra directa.
   *
   * ⚠️ El monto NO viaja en el body: sale de `cantidad × precio unitario`. Si
   * lo mandara el cliente, dos recepciones de la misma línea podrían sumar
   * algo distinto del total de la factura sin que nadie se entere.
   *
   * ⚠️ El **precio** sí viaja, y es opcional (`dto.unitPrice`): pediste 10 a $7
   * y te facturaron $7,50. La línea conserva lo PEDIDO y esta recepción guarda
   * lo que COSTÓ —en el monto de su gasto—, así que el total de la factura y el
   * precio de cotización del rollo salen del precio real sin reescribir el
   * pedido. Antes había que corregir la línea ANTES de recibir, y con algo ya
   * recibido no se podía por ninguna puerta.
   *
   * ⚠️ Todo en UNA transacción: un gasto creado sin subir `received` dejaría
   * la línea pidiendo de nuevo lo que ya llegó, y volver a recibirla cargaría
   * el filamento dos veces en el inventario.
   */
  async receive(
    organizationId: string,
    id: string,
    lineId: string,
    dto: PurchaseReceiveDto,
  ) {
    // Lectura temprana: la factura ajena, anulada o la línea que no es suya
    // salen sin abrir una transacción.
    const previa = await this.mia(organizationId, id);
    if (previa.voidedAt) throw new BadRequestException('La factura está anulada');
    if (!previa.lines.some((l) => l.id === lineId)) {
      throw new NotFoundException('Esa línea no es de esta factura');
    }

    const fecha = dto.date ? new Date(dto.date) : new Date();

    const materialId = await this.prisma.$transaction(async (tx) => {
      /**
       * ⚠️ **TODO lo que decide el monto se lee DESPUÉS del candado**: el envío,
       * lo que vale cada línea y cuánto ya llegó. Leído afuera, otra petición
       * podía fijar el envío (o recibir la misma línea) entre la lectura y el
       * gasto, y la recepción se cobraba sin el envío o recibía de más. Ver
       * `bloquearFactura`.
       */
      await this.bloquearFactura(tx, organizationId, id);
      const f = await this.mia(organizationId, id, tx);
      if (f.voidedAt) throw new BadRequestException('La factura está anulada');
      const linea = f.lines.find((l) => l.id === lineId);
      if (!linea) throw new NotFoundException('Esa línea no es de esta factura');

      const pendiente = linea.quantity - linea.received;
      if (pendiente <= 0) throw new BadRequestException('Esa línea ya llegó entera');
      if (dto.quantity > pendiente) {
        throw new BadRequestException(
          `Pediste ${linea.quantity} y ya recibiste ${linea.received}: no puedes recibir ${dto.quantity} más.`,
        );
      }

      /**
       * ⚠️ **EL PRECIO QUE TE COBRARON.** Sin informar nada se usa el de la
       * línea, que es el caso normal (llegó a lo pactado). `?? ` y no `||`: un
       * precio informado de **0** es un dato verdadero —un rollo regalado— y con
       * `||` se habría leído como "no informó nada" y cobrado el pedido.
       *
       * ⚠️ **La línea NO se reescribe.** Es el pedido, y lo que falta llegar se
       * sigue valuando a ese precio; pisarla dejaría la factura sin memoria de lo
       * que habías acordado.
       */
      const precio = dto.unitPrice ?? n(linea.unitPrice);
      /**
       * ⚠️ **EL ENVÍO VA EN EL MONTO DEL GASTO**: su parte (repartida por el valor
       * neto de las líneas) sube el costo por unidad de lo que entra. Es el MISMO
       * camino que el precio: de este monto salen el precio del rollo
       * (`recalcularPrecioDelRollo`) y el paquete del insumo
       * (`paqueteSigueALaUltimaCompra`), así que no hace falta otro.
       *
       * Va encima del precio de ESTA entrega, aunque sea uno informado: el envío
       * es un costo de traerla, no parte del precio del proveedor. Las líneas y el
       * envío ya no cambian (con algo recibido no se corrigen), así que la parte
       * de la línea es la misma en todas sus recepciones.
       */
      const cargoDeLinea = cargosDeLineas(f.lines, f.extraCharges)[f.lines.indexOf(linea)] ?? 0;
      const monto = montoDeRecepcion(dto.quantity, precio, cargoDeLinea, linea.quantity);
      /** Lo que cuesta UNA unidad con su envío: con eso nace la ficha nueva. */
      const costoUnitario = montoDeRecepcion(1, precio, cargoDeLinea, linea.quantity);

      // ⚠️ Una línea que pide algo nuevo y NO dice qué es no se adivina: adivinar
      // "filamento" es justo lo que dejaba un rollo llamado "Impresora A2". El
      // schema Zod ya lo frena al cargar la factura; esto cubre una fila vieja o
      // un script. Antes de cualquier escritura: el 400 sale sin haber escrito nada.
      if (!linea.materialId && !linea.printerId && !linea.componentId && !linea.nuevoTipo) {
        throw new BadRequestException(
          'Esa línea pide algo que todavía no tienes pero no dice si es filamento, impresora o insumo. Elígelo en la factura antes de recibir.',
        );
      }

      // Una ficha que nace acá: lo que nunca compraste no existía hasta que
      // llegó. El resto de sus datos se corrige después desde su catálogo.
      let matId = linea.materialId;
      let impId = linea.printerId;
      let insId = linea.componentId;
      if (!matId && !impId && !insId && linea.nombreNuevo) {
        if (linea.nuevoTipo === 'COMPONENT') {
          /**
           * UN INSUMO QUE NACE AL RECIBIR (placa, boquilla, empaque).
           *
           * ⚠️ **`scope: 'PER_ORDER'` y no el default `PER_PIECE`.** Lo que
           * entra por acá suele ser una herramienta —una placa de impresión no
           * se gasta en cada pieza—, y con `PER_PIECE` la calculadora le
           * sumaría su precio ENTERO a cada unidad del pedido si alguien la
           * eligiera. Ninguno de los dos es exacto para algo durable; este es
           * el menos dañino, y se cambia con un click desde su catálogo.
           *
           * `unitsPerPackage: 1` porque la línea cuenta unidades, no paquetes:
           * el costo por unidad es el precio que te cobraron.
           */
          const nuevo = await tx.component.create({
            data: {
              organizationId,
              name: linea.nombreNuevo,
              packagePrice: costoUnitario,
              unitsPerPackage: 1,
              scope: 'PER_ORDER',
            },
          });
          insId = nuevo.id;
          // Repuntar la línea: así una segunda recepción parcial reusa la ficha
          // en vez de crear otra, igual que con el filamento y la impresora.
          await tx.purchaseInvoiceLine.update({ where: { id: lineId }, data: { componentId: insId } });
        } else if (linea.nuevoTipo === 'PRINTER') {
          // Nace con el precio de la compra; horas de vida y consumo quedan en
          // el default y se corrigen desde el catálogo de impresoras.
          // Nace con lo que COSTÓ, no con lo que pediste.
          const nueva = await tx.printer.create({
            data: { organizationId, name: linea.nombreNuevo, price: costoUnitario },
          });
          impId = nueva.id;
          // ⚠️ Repuntar la línea no es cosmético: el gasto de abajo decide
          // EQUIPMENT/CONSUMABLE e `isInvestment` por `impId`. Sin esto, una
          // impresora entraría como consumible y quedaría fuera de la
          // reposición de equipos.
          await tx.purchaseInvoiceLine.update({ where: { id: lineId }, data: { printerId: impId } });
        } else {
          const nueva = await tx.material.create({
            data: {
              organizationId,
              name: linea.nombreNuevo,
              rollPrice: costoUnitario,
              ...(dto.rollGrams ? { rollGrams: dto.rollGrams } : {}),
              /**
               * ⚠️ **La ficha nace CON SU TIPO, y eso no es cosmético.**
               * `preciosPorTipo` hace `if (!type) continue`: una ficha muda
               * queda fuera del precio de cotización, así que la calculadora
               * cotizaría sin contar lo que costó ese rollo — sin avisar. Hasta
               * el 2026-10-20 nacían solo con nombre y precio.
               *
               * El tipo lo EXIGE el contrato para un filamento nuevo; la marca
               * y el color pueden faltar y por eso van con `?? null`.
               */
              type: linea.nuevoTipoFilamento ?? null,
              brand: linea.nuevaMarca ?? null,
              color: linea.nuevoColor ?? null,
            },
          });
          matId = nueva.id;
          await tx.purchaseInvoiceLine.update({ where: { id: lineId }, data: { materialId: matId } });
        }
      }

      const gasto = await tx.expense.create({
        data: {
          organizationId,
          date: fecha,
          category: impId ? 'EQUIPMENT' : 'CONSUMABLE',
          description: `Compra ${linea.nombreNuevo ?? linea.material?.name ?? linea.printer?.name ?? linea.component?.name ?? ''}`.trim(),
          amount: monto,
          quantity: dto.quantity,
          isInvestment: impId != null,
          materialId: matId,
          printerId: impId,
          componentId: insId,
          providerId: f.supplierId,
          /**
           * ⚠️ **ACÁ SE TAPA EL CALLEJÓN.** El gasto que nace de una factura no
           * se puede corregir después —`noSeTocaDesdeGastos` lo rechaza y
           * `EditarCompra` tampoco lo abre—, así que si la recarga no se copia
           * en este instante, ese rollo **no se puede marcar nunca**. El dato
           * lo trae la línea porque es la factura la que lo dice.
           *
           * `?? null`: `false` es "con carrete", un dato tan verdadero como
           * `true`; `null` es "no se registró".
           */
          isRefill: linea.isRefill ?? null,
          // ⚠️ Esto es lo que le dice a Caja que su plata ya se contó.
          purchaseInvoiceLineId: lineId,
        },
      });

      await tx.purchaseInvoiceLine.update({
        where: { id: lineId },
        data: { received: linea.received + dto.quantity },
      });
      // Solo un insumo que YA existía: el que nace acá ya nace con este precio.
      if (linea.componentId) {
        await this.paqueteSigueALaUltimaCompra(tx, organizationId, linea.componentId, { siEsLaUltima: gasto.id });
      }
      return matId;
    });

    // Fuera de la transacción: lee la última compra, que recién ahora existe.
    await this.expenses.recalcularPrecioDelRollo(organizationId, materialId);
    return this.get(organizationId, id);
  }

  /**
   * EL PAQUETE DEL INSUMO SIGUE A SU ÚLTIMA COMPRA (28/11): espejo de
   * `recalcularPrecioDelRollo` del filamento, pero SOLO cuando la recepción que
   * se acaba de crear es la compra más reciente de la ficha (por fecha y, a
   * igualdad, por `createdAt`). Si hay una posterior, ese precio es más nuevo y
   * no se toca. Antes recibir no movía `packagePrice` y la C-0009 dejaba la
   * argolla con el costo viejo.
   *
   * La cuenta es `paqueteDesdeCompraDeInsumo`, la MISMA que usa Unir: con dos
   * cuentas, unir y recibir dirían precios distintos para la misma compra.
   *
   * Dentro de la transacción de `receive()`/`unreceive()`: la recepción y el
   * precio quedan juntos o ninguno. No se reintenta (regla: nunca reintentar con
   * una transacción abierta).
   *
   * - Al RECIBIR (`siEsLaUltima`): solo si el gasto recién creado es la última
   *   compra; si hay una posterior, ese precio es más nuevo y no se toca.
   * - Al DESHACER (sin opción): el inverso exacto, y solo si la recepción
   *   borrada ERA la última compra (eso lo decide `unreceive` antes de borrar).
   *   El paquete queda como lo deja la última compra que QUEDA, con la misma
   *   regla por origen. Sin ninguna compra con cantidad se deja el precio que
   *   había: ponerlo en 0 haría cotizar gratis, igual que con el rollo.
   */
  private async paqueteSigueALaUltimaCompra(
    tx: Prisma.TransactionClient,
    organizationId: string,
    componentId: string,
    opciones: { siEsLaUltima?: string } = {},
  ) {
    const ficha = await tx.component.findFirst({ where: { id: componentId, organizationId } });
    if (!ficha) return;
    const ultima = await ultimaCompraDeInsumo(tx, organizationId, [componentId]);
    if (!ultima) return;
    if (opciones.siEsLaUltima !== undefined && ultima.id !== opciones.siEsLaUltima) return;
    const paquete = paqueteDesdeCompraDeInsumo(
      { ...ultima, amount: Number(ultima.amount) },
      ficha.unitsPerPackage,
      ficha.unitsPerPackage,
    );
    if (paquete === null) return;
    await tx.component.updateMany({ where: { id: componentId, organizationId }, data: { packagePrice: paquete } });
  }

  /**
   * DESHACER LA ÚLTIMA RECEPCIÓN de una línea: **el inverso exacto de
   * `receive()`**.
   *
   * ⚠️ Es la SALIDA del callejón. Un gasto nacido de una factura no se toca
   * desde Gastos, y una línea ya recibida no se puede corregir ni anular: sin
   * esta puerta, una recepción mal cargada quedaba congelada para siempre y los
   * cuatro mensajes de error se mandaban unos a otros en círculo.
   *
   * ⚠️ **No es un borrado libre.** Cada recepción creó UN gasto con su
   * cantidad; esto borra **ese** gasto y baja `received` en **esa misma**
   * cantidad. Si no aparece el gasto, corta: bajar `received` a ciegas dejaría
   * la línea pidiendo de nuevo mercadería que sí llegó, y volver a recibirla
   * cargaría el filamento dos veces.
   *
   * ⚠️ **No mueve la caja.** Ese gasto nunca movió plata (la plata son los
   * abonos, y el gasto nació marcado con su línea justamente para no contarla
   * dos veces): borrarlo tampoco puede moverla. Fijado con número clavado en el
   * spec.
   *
   * ⚠️ **La ficha que nació al recibir NO se borra**: puede estar ya en una
   * cotización o en un pedido. Lo que vuelve atrás es la compra. Y la línea
   * conserva su enlace a esa ficha, así que volver a recibirla la reusa en vez
   * de crear una duplicada.
   */
  async unreceive(organizationId: string, id: string, lineId: string) {
    const f = await this.mia(organizationId, id);
    if (f.voidedAt) {
      throw new BadRequestException('La factura está anulada: no hay recepciones que deshacer.');
    }

    const linea = f.lines.find((l) => l.id === lineId);
    if (!linea) throw new NotFoundException('Esa línea no es de esta factura');
    if (linea.received <= 0) {
      throw new BadRequestException('De esa línea no llegó nada todavía: no hay nada que deshacer.');
    }

    // La ÚLTIMA recepción: la más nueva por fecha y, a igualdad, por
    // `createdAt`. Mismo criterio que el precio del rollo, que también sigue a
    // la última compra.
    const gasto = await this.prisma.expense.findFirst({
      where: { organizationId, purchaseInvoiceLineId: lineId },
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
    });
    if (!gasto) {
      throw new BadRequestException(
        'Esta línea figura recibida pero no tiene ninguna compra asociada, así que no se sabe cuánto bajar. Hay que revisarla a mano.',
      );
    }

    const cantidad = gasto.quantity ?? 0;
    if (cantidad <= 0 || cantidad > linea.received) {
      throw new BadRequestException(
        `La última compra de esta línea dice ${cantidad} y la línea tiene ${linea.received} recibido(s): las cuentas no cierran y deshacer la dejaría peor. Hay que revisarla a mano.`,
      );
    }

    // ⚠️ Todo en UNA transacción, igual que al recibir: borrar el gasto sin
    // bajar `received` deja la línea mintiendo, y bajar `received` sin borrar
    // el gasto deja la compra duplicada al volver a recibir.
    await this.prisma.$transaction(async (tx) => {
      // ¿La recepción que se borra ERA la compra más reciente de la ficha? Se
      // pregunta ANTES de borrar. Si después hubo otra compra, el precio ya viene
      // de esa y no se toca: es la regla simétrica a la de recibir.
      const eraLaUltima =
        gasto.componentId != null &&
        (await ultimaCompraDeInsumo(tx, organizationId, [gasto.componentId]))?.id === gasto.id;
      await tx.expense.delete({ where: { id: gasto.id } });
      await tx.purchaseInvoiceLine.update({
        where: { id: lineId },
        data: { received: linea.received - cantidad },
      });
      // El inverso de recibir: el paquete vuelve al de la última compra que queda.
      if (eraLaUltima && gasto.componentId) await this.paqueteSigueALaUltimaCompra(tx, organizationId, gasto.componentId);
    });

    // Fuera de la transacción: el precio del rollo tiene que volver al de la
    // compra ANTERIOR, y para eso la que se borró ya no puede existir.
    await this.expenses.recalcularPrecioDelRollo(organizationId, gasto.materialId);
    return this.get(organizationId, id);
  }

  /** Anular un abono: la plata vuelve a la caja y la fila queda en el historial. */
  async voidPayment(organizationId: string, id: string, paymentId: string, dto: PurchaseVoidDto) {
    await this.mia(organizationId, id);
    const pago = await this.prisma.purchaseInvoicePayment.findFirst({
      where: { id: paymentId, invoiceId: id, organizationId },
    });
    if (!pago) throw new NotFoundException('No existe ese abono');
    if (pago.voidedAt) throw new BadRequestException('Ese abono ya estaba anulado');
    this.exigirConfirmacion(pago.createdAt, dto, 'Este abono');
    if (!pago.tomadoDeFacturaId) {
      await exigirConfirmacionDeConciliacion(this.prisma, organizationId, [pago.date], dto.confirmoConciliacion);
    }

    await this.prisma.purchaseInvoicePayment.update({
      where: { id: paymentId },
      data: { voidedAt: new Date(), voidReason: dto.reason },
    });
    return this.get(organizationId, id);
  }
}
@Controller('purchase-invoices')
export class PurchaseInvoicesController {
  constructor(private readonly service: PurchaseInvoicesService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.service.list(user.organizationId);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.get(user.organizationId, id);
  }

  @Permiso('purchases.manage')
  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(PurchaseInvoiceCreateSchema)) dto: PurchaseInvoiceCreateDto,
  ) {
    return this.service.create(user.organizationId, dto);
  }

  @Permiso('purchases.manage')
  @Put(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(PurchaseInvoiceUpsertSchema)) dto: PurchaseInvoiceUpsertDto,
  ) {
    return this.service.update(user.organizationId, id, dto);
  }

  /**
   * El envío / otros cargos. Su propia puerta: corregir la factura no lo lleva,
   * y acá vive la regla «nada recibido todavía» (409).
   */
  @Permiso('purchases.manage')
  @Put(':id/extra-charges')
  fijarCargo(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(PurchaseInvoiceExtraChargesSchema)) dto: PurchaseInvoiceExtraChargesDto,
  ) {
    return this.service.fijarCargo(user.organizationId, id, dto);
  }

  /** Anular es POST y pide motivo: no es un DELETE, la factura sigue existiendo. */
  @Permiso('purchases.manage')
  @Post(':id/void')
  void(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(PurchaseVoidSchema)) dto: PurchaseVoidDto,
  ) {
    return this.service.void(user.organizationId, id, dto);
  }

  @Permiso('purchases.manage')
  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.remove(user.organizationId, id);
  }

  @Permiso('purchases.manage')
  @Post(':id/payments')
  addPayment(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(PurchaseInvoicePaymentSchema)) dto: PurchaseInvoicePaymentDto,
  ) {
    return this.service.addPayment(user.organizationId, id, dto);
  }

  @Permiso('purchases.manage')
  @Post(':id/lines/:lineId/receive')
  receive(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('lineId') lineId: string,
    @Body(new ZodValidationPipe(PurchaseReceiveSchema)) dto: PurchaseReceiveDto,
  ) {
    return this.service.receive(user.organizationId, id, lineId, dto);
  }

  /**
   * Deshacer la última recepción. **Sin cuerpo a propósito**: no hay nada que
   * elegir, se revierte exactamente la recepción que se hizo (su gasto y su
   * cantidad). Un `quantity` del cliente podría no coincidir con ninguna
   * recepción real y dejaría `received` contando algo que nunca pasó.
   */
  @Permiso('purchases.manage')
  @Post(':id/lines/:lineId/unreceive')
  unreceive(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('lineId') lineId: string,
  ) {
    return this.service.unreceive(user.organizationId, id, lineId);
  }

  @Permiso('purchases.manage')
  @Post(':id/payments/:paymentId/void')
  voidPayment(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('paymentId') paymentId: string,
    @Body(new ZodValidationPipe(PurchaseVoidSchema)) dto: PurchaseVoidDto,
  ) {
    return this.service.voidPayment(user.organizationId, id, paymentId, dto);
  }
}

@Module({
  imports: [ExpensesModule],
  controllers: [PurchaseInvoicesController],
  providers: [PurchaseInvoicesService],
  exports: [PurchaseInvoicesService],
})
export class PurchaseInvoicesModule {}
