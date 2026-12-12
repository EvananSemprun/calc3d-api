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
  Patch,
  Post,
} from '@nestjs/common';
import {
  D,
  LoanCreateSchema,
  LoanPaymentCreateSchema,
  LoanPaymentVoidSchema,
  LoanUpdateSchema,
  loanBalance,
  loanPaid,
  loanProgress,
  payOffEstimate,
  toCents,
  type LoanCreateDto,
  type LoanPaymentVoidDto,
  type PaymentFrequency,
  type LoanPaymentCreateDto,
  type LoanUpdateDto,
} from '@calc3d/shared';
import { Permiso } from '../permisos/decoradores';
import { CurrentUser, type AuthUser } from '../common/auth-user';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { exigirConfirmacionDeConciliacion } from '../common/conciliacion-guard';
import { PrismaService } from '../prisma/prisma.service';
import { CashModule } from '../cash/cash.module';
import { CashService } from '../cash/cash.service';
import {
  PurchaseInvoicesModule,
  PurchaseInvoicesService,
} from '../purchase-invoices/purchase-invoices.module';
import { deudaPorProveedor } from '../purchase-invoices/deuda-por-proveedor';

/**
 * DEUDA — los préstamos con los que se compró equipo, y sus pagos.
 *
 * El **saldo se DERIVA** (capital − abonos) con los helpers puros de
 * `shared/calc/loan.ts`; nunca se almacena, igual que el saldo de un pedido.
 *
 * Un pago de préstamo **no genera un `Expense`**: el equipo ya entró al ledger
 * como inversión, y contar además cada cuota sería contar la misma máquina dos
 * veces. Devolver capital no es un costo.
 */
const incluir = {
  // El NOMBRE de quien puso cada cuota viaja con el pago: sin esto, la
  // pantalla y el reporte de Excel tendrían que ir a buscarlo por separado y
  // podrían mostrar cosas distintas sobre el mismo pago.
  payments: {
    orderBy: { date: 'asc' },
    include: { counterparty: { select: { id: true, name: true } } },
  },
  printer: { select: { id: true, name: true } },
  counterparty: { select: { id: true, name: true, kind: true } },
} as const;

type LoanConPagos = {
  id: string;
  name: string;
  principal: unknown;
  monthlyPayment: unknown;
  paymentFrequency: PaymentFrequency;
  concept: string | null;
  nextDueDate: Date | null;
  startDate: Date | null;
  closedAt: Date | null;
  notes: string | null;
  printerId: string | null;
  printer: { id: string; name: string } | null;
  counterparty: { id: string; name: string; kind: string } | null;
  payments: {
    id: string;
    date: Date;
    amount: unknown;
    reference: string | null;
    counterpartyId: string | null;
    counterparty: { id: string; name: string } | null;
    accountId: string | null;
    refundable: boolean;
    source: string;
    voidedAt: Date | null;
    voidReason: string | null;
  }[];
};

/** Arma la respuesta campo por campo: nunca se devuelve la fila cruda. */
function serialize(l: LoanConPagos, now = new Date()) {
  const principal = Number(l.principal);
  const monthlyPayment = Number(l.monthlyPayment);
  const payments = l.payments.map((p) => ({
    id: p.id,
    date: p.date.toISOString(),
    amount: Number(p.amount),
    reference: p.reference,
    counterpartyId: p.counterpartyId,
    counterparty: p.counterparty,
    accountId: p.accountId,
    /** Si el que lo pagó de su bolsillo queda con una deuda a favor. */
    generatesDebt: p.refundable,
    source: p.source,
    voidedAt: p.voidedAt?.toISOString() ?? null,
    voidReason: p.voidReason,
  }));

  /**
   * ⚠️ Un pago ANULADO no baja el saldo, pero **no se borra de la lista**: el
   * historial tiene que mostrar que existió y que se anuló. Por eso el saldo se
   * calcula sobre los vigentes y la pantalla recibe los dos.
   */
  const vigentes = payments.filter((p) => p.voidedAt == null);
  const balance = loanBalance(principal, vigentes);
  const frequency = l.paymentFrequency;

  return {
    id: l.id,
    name: l.name,
    concept: l.concept,
    principal,
    /** La cuota OBJETIVO, en su frecuencia. No es un promedio ni un compromiso. */
    installmentTarget: monthlyPayment,
    paymentFrequency: frequency,
    counterparty: l.counterparty,
    nextDueDate: l.nextDueDate?.toISOString() ?? null,
    startDate: l.startDate?.toISOString() ?? null,
    closedAt: l.closedAt?.toISOString() ?? null,
    notes: l.notes,
    printer: l.printer,
    payments,
    // Derivados: la única fuente de estos números.
    paid: loanPaid(vigentes),
    balance,
    progress: loanProgress(principal, vigentes),
    /** Activo o Pagado, derivado del saldo. No hay "Cancelado". */
    status: balance <= 0 || l.closedAt ? ('PAGADO' as const) : ('ACTIVO' as const),
    /** Las DOS lecturas: al ritmo objetivo y al ritmo real. */
    estimate: payOffEstimate({
      balance,
      installment: monthlyPayment,
      frequency,
      payments: vigentes,
      startDate: l.startDate,
      now,
    }),
  };
}

const fecha = (v?: string | null) => (v ? new Date(v) : null);

/**
 * CERRAR UN PRÉSTAMO QUE TODAVÍA SE DEBE: no se puede, y no es burocracia.
 *
 * `closedAt` es lo que **saca la cuota del punto de equilibrio**
 * (`monthlyLoanPayments` filtra por `!closedAt`) y lo que saca el saldo del
 * `lenderBalance` de Caja (`cash.service.ts` pide los préstamos con
 * `closedAt: null`). Cerrar uno debiendo borra esa deuda de las dos pantallas
 * de dinero sin que nadie la haya pagado.
 *
 * ⚠️ Y hay una tercera lectura que NO se movería: el `totals.prestamista` de
 * `overview` suma TODOS los préstamos, cerrados incluidos. Con un cierre
 * debiendo, Caja diría $0 y Deuda $750 sobre la misma plata. Con esta guarda un
 * préstamo cerrado tiene siempre saldo 0, así que las dos coinciden.
 *
 * El campo significa literalmente "cuándo se terminó de pagar" —de él sale el
 * estado PAGADO—, y el caso real (el prestamista perdonó el resto, o se pagó
 * por fuera) ya tiene un camino que no miente: registrar el pago que falta, o
 * corregir el capital. Por eso se impide en vez de avisar.
 *
 * ⚠️ **Reabrir siempre se puede**: cerrar no es borrar, y un cierre por error
 * tiene que poder deshacerse.
 */
function exigirSaldado(closedAt: string | null | undefined, saldo: number, nombre: string) {
  if (!closedAt || saldo <= 0) return;
  throw new ConflictException(
    `Todavía debes $${saldo} de “${nombre}”: registra el pago que falta (o corrige el capital) antes de cerrarlo. ` +
      'Cerrarlo debiendo saca esa deuda del punto de equilibrio y de Caja como si estuviera pagada.',
  );
}

@Injectable()
export class LoansService {
  constructor(
    private prisma: PrismaService,
    private cash: CashService,
    /**
     * Las facturas de compra, para el TERCER bloque de la pantalla. Se piden al
     * mismo servicio que usa Compras: acá no se consulta la tabla por separado
     * ni se recalcula el saldo de una factura.
     */
    private purchaseInvoices: PurchaseInvoicesService,
  ) {}

  list(organizationId: string) {
    return this.prisma.loan
      .findMany({ where: { organizationId }, include: incluir, orderBy: { createdAt: 'asc' } })
      .then((ls) => ls.map((l) => serialize(l as LoanConPagos)));
  }

  /**
   * LAS TRES DEUDAS de la pantalla.
   *
   * Son cosas distintas que comparten la palabra "deuda": lo que le debes al
   * **prestamista** (capital menos pagos), lo que el negocio le debe al
   * **propietario** por lo que puso (equipos, diseñador, aportes) y lo que le
   * debes a los **proveedores** (mercadería que ya recibiste sin pagar; lo pedido y no
   * recibido va aparte, como `comprometido`). Los pagos por
   * conciliación caen en la segunda, que es donde de verdad se aplican.
   *
   * ⚠️ Las obligaciones se piden al **mismo servicio que usa Caja** y las
   * facturas al **mismo servicio que usa Compras**. Si acá se recalcularan, el
   * día que un filtro cambie las pantallas van a decir cosas distintas sobre la
   * misma deuda — es el motivo por el que el reporte de Excel también reusa
   * `CashService`.
   *
   * ⚠️ **`totals` lo arma el SERVIDOR y el total es la suma de sus tres
   * partes.** Si el panel sumara por su cuenta habría dos caminos al mismo
   * número, y un total que no cuadra con los bloques que tiene debajo es peor
   * que no tener total.
   */
  async overview(organizationId: string) {
    const [loans, caja, facturas] = await Promise.all([
      this.list(organizationId),
      this.cash.summary(organizationId),
      this.purchaseInvoices.list(organizationId),
    ]);

    const prestamista = toCents(loans.reduce((s, l) => s.plus(l.balance), D(0)));
    const propietario = caja.financing.owedToOwner;
    const proveedores = deudaPorProveedor(facturas);

    return {
      loans,
      /** Lo que el negocio le debe a la contraparte, obligación por obligación. */
      owner: {
        counterparty: caja.counterparty,
        obligations: caja.obligations,
        total: propietario,
        applicationOrder: caja.applicationOrder,
      },
      /** Lo que le debes a cada proveedor. La GESTIÓN de cada factura vive en Compras. */
      suppliers: proveedores,
      /** Los tres bloques y su suma. El panel los muestra, no los calcula. */
      totals: {
        prestamista,
        propietario,
        proveedores: proveedores.total,
        /**
         * Lo pedido y no recibido. ⚠️ **NO entra en `total`**: no se debe todavía.
         * Es lo que el Dashboard muestra al lado del punto de equilibrio.
         */
        comprometido: proveedores.comprometido,
        total: toCents(D(prestamista).plus(propietario).plus(proveedores.total)),
      },
    };
  }

  async get(organizationId: string, id: string) {
    const loan = await this.prisma.loan.findFirst({
      where: { id, organizationId },
      include: incluir,
    });
    if (!loan) throw new NotFoundException('No existe ese préstamo');
    return serialize(loan as LoanConPagos);
  }

  async create(organizationId: string, dto: LoanCreateDto) {
    // Un préstamo que NACE cerrado nace debiendo todo su capital: sin esto, la
    // guarda de `update` no cerraría nada (es su gemela alcanzable).
    exigirSaldado(dto.closedAt, dto.principal, dto.name);
    const loan = await this.prisma.loan.create({
      data: {
        organizationId,
        name: dto.name,
        principal: dto.principal,
        monthlyPayment: dto.monthlyPayment ?? 0,
        paymentFrequency: dto.paymentFrequency ?? 'MONTHLY',
        counterpartyId: await this.acreedor(organizationId, dto.counterpartyId),
        concept: dto.concept ?? null,
        nextDueDate: fecha(dto.nextDueDate),
        startDate: fecha(dto.startDate),
        closedAt: fecha(dto.closedAt),
        notes: dto.notes ?? null,
        printerId: dto.printerId ?? null,
      },
      include: incluir,
    });
    return serialize(loan as LoanConPagos);
  }

  async update(organizationId: string, id: string, dto: LoanUpdateDto) {
    const actual = await this.get(organizationId, id);
    // El saldo sale del MISMO `serialize` que dibuja la pantalla: acá no se
    // vuelve a restar capital menos pagos.
    exigirSaldado(dto.closedAt, actual.balance, actual.name);
    const loan = await this.prisma.loan.update({
      where: { id },
      data: {
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.principal !== undefined && { principal: dto.principal }),
        ...(dto.monthlyPayment !== undefined && { monthlyPayment: dto.monthlyPayment }),
        ...(dto.paymentFrequency !== undefined && { paymentFrequency: dto.paymentFrequency }),
        ...(dto.counterpartyId !== undefined && {
          counterpartyId: await this.acreedor(organizationId, dto.counterpartyId),
        }),
        ...(dto.concept !== undefined && { concept: dto.concept ?? null }),
        ...(dto.nextDueDate !== undefined && { nextDueDate: fecha(dto.nextDueDate) }),
        ...(dto.startDate !== undefined && { startDate: fecha(dto.startDate) }),
        ...(dto.closedAt !== undefined && { closedAt: fecha(dto.closedAt) }),
        ...(dto.notes !== undefined && { notes: dto.notes ?? null }),
        ...(dto.printerId !== undefined && { printerId: dto.printerId ?? null }),
      },
      include: incluir,
    });
    return serialize(loan as LoanConPagos);
  }

  async remove(organizationId: string, id: string) {
    await this.get(organizationId, id);
    await this.prisma.loan.delete({ where: { id } });
    return { ok: true };
  }

  async addPayment(organizationId: string, id: string, dto: LoanPaymentCreateDto) {
    const loan = await this.get(organizationId, id);

    // ⚠️ No se puede amortizar mas que el saldo: el capital devuelto de mas no
    // es un saldo a favor, es un error de carga. `loanBalance` lo recorta en 0
    // y el exceso quedaria invisible.
    if (dto.amount > loan.balance + 0.005) {
      throw new BadRequestException(
        `Ese pago ($${dto.amount}) es mayor que el saldo pendiente ($${loan.balance}).`,
      );
    }

    await exigirConfirmacionDeConciliacion(this.prisma, organizationId, [dto.date], dto.confirmoConciliacion);
    const counterpartyId = await this.pagador(organizationId, dto);
    await this.prisma.loanPayment.create({
      data: {
        organizationId,
        loanId: id,
        date: new Date(dto.date),
        amount: dto.amount,
        reference: dto.reference ?? null,
        counterpartyId,
        accountId: dto.accountId ?? null,
        // Solo significa algo si lo puso alguien: si pago la caja, no hay a
        // quien deberle.
        refundable: counterpartyId != null && dto.generatesDebt,
      },
    });
    return this.get(organizationId, id);
  }

  /**
   * Anular NO borra: el pago queda en el historial con su motivo y el saldo se
   * recalcula sobre los vigentes. Mismo patron que `CashReconciliation`.
   */
  async voidPayment(organizationId: string, id: string, paymentId: string, dto: LoanPaymentVoidDto) {
    const pago = await this.prisma.loanPayment.findFirst({
      where: { id: paymentId, loanId: id, organizationId },
    });
    if (!pago) throw new NotFoundException('No existe ese pago');
    // Anular dos veces no puede mover el saldo dos veces.
    if (pago.voidedAt) throw new ConflictException('Ese pago ya está anulado');
    // Anular DEVUELVE la plata a la caja en la fecha del pago: también la mueve.
    await exigirConfirmacionDeConciliacion(this.prisma, organizationId, [pago.date], dto.confirmoConciliacion);

    await this.prisma.loanPayment.update({
      where: { id: paymentId },
      data: { voidedAt: new Date(), voidReason: dto.reason },
    });
    return this.get(organizationId, id);
  }

  /** La contraparte tiene que ser de ESTA organizacion. Es el IDOR obvio. */
  private async acreedor(organizationId: string, counterpartyId?: string | null) {
    if (!counterpartyId) return null;
    const cp = await this.prisma.counterparty.findFirst({
      where: { id: counterpartyId, organizationId },
      select: { id: true },
    });
    if (!cp) throw new NotFoundException('No existe esa contraparte');
    return cp.id;
  }

  /**
   * Quien aporto la plata del pago. Sin contraparte la puso la caja; con
   * contraparte se valida contra la organizacion.
   */
  private async pagador(organizationId: string, dto: LoanPaymentCreateDto) {
    return dto.counterpartyId ? this.acreedor(organizationId, dto.counterpartyId) : null;
  }
}
@Controller('loans')
export class LoansController {
  constructor(private service: LoansService) {}

  /**
   * Las dos deudas. Va ANTES de `@Get(':id')`: con una ruta literal después,
   * Nest la tomaría como un id.
   */
  @Get('overview')
  overview(@CurrentUser() user: AuthUser) {
    return this.service.overview(user.organizationId);
  }

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.service.list(user.organizationId);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.get(user.organizationId, id);
  }

  @Permiso('loans.manage')
  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(LoanCreateSchema)) dto: LoanCreateDto,
  ) {
    return this.service.create(user.organizationId, dto);
  }

  @Permiso('loans.manage')
  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(LoanUpdateSchema)) dto: LoanUpdateDto,
  ) {
    return this.service.update(user.organizationId, id, dto);
  }

  @Permiso('loans.manage')
  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.remove(user.organizationId, id);
  }

  @Permiso('loans.manage')
  @Post(':id/payments')
  addPayment(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(LoanPaymentCreateSchema)) dto: LoanPaymentCreateDto,
  ) {
    return this.service.addPayment(user.organizationId, id, dto);
  }

  /**
   * Anular, no borrar. El pago queda en el historial con su motivo.
   *
   * ⚠️ Es `POST` y no `DELETE` a proposito: `DELETE` promete que la fila
   * desaparece, y acá no desaparece.
   */
  @Permiso('loans.manage')
  @Post(':id/payments/:paymentId/void')
  voidPayment(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('paymentId') paymentId: string,
    @Body(new ZodValidationPipe(LoanPaymentVoidSchema)) dto: LoanPaymentVoidDto,
  ) {
    return this.service.voidPayment(user.organizationId, id, paymentId, dto);
  }
}

@Module({
  imports: [CashModule, PurchaseInvoicesModule],
  controllers: [LoansController],
  providers: [LoansService],
  exports: [LoansService],
})
export class LoansModule {}
