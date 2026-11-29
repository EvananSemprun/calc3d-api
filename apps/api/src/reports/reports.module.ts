import { Controller, Get, Injectable, Module, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import ExcelJS from 'exceljs';
import {
  CASH_SIGN,
  ETIQUETA_DE_ESTADO,
  breakEvenLevels,
  fixedCostsTotal,
  businessDateKey,
  descripcionDeLinea,
  groupPurchases,
  monthlyLoanPayments,
  orderBalance,
  orderPaid,
  orderTotal,
  stockTotal,
  type CashCategory,
  type FixedCost,
  type OrderLine,
} from '@calc3d/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, type AuthUser } from '../common/auth-user';
import { PrismaService } from '../prisma/prisma.service';
import { FilamentModule } from '../filament/filament.module';
import { FilamentService } from '../filament/filament.service';
import { GoalsModule, GoalsService } from '../goals/goals.module';
import { LoansModule, LoansService } from '../loans/loans.module';
import { PrintersModule, PrintersService } from '../printers/printers.module';
import { CashModule, CashService } from '../cash/cash.module';
import { ExpensesModule } from '../expenses/expenses.module';
import { ResultadoDeOperacionService } from '../expenses/resultado-de-operacion.service';

/** Cómo se lee cada frecuencia al lado de la cuota objetivo. */
const CADA: Record<'WEEKLY' | 'BIWEEKLY' | 'MONTHLY', string> = {
  WEEKLY: 'por semana',
  BIWEEKLY: 'cada quincena',
  MONTHLY: 'por mes',
};

/**
 * REPORTE EN EXCEL — el libro que reemplaza a `bananolab.xlsx`.
 *
 * Decisión del dueño (2026-09-07): la app y el Excel **conviven, pero el Excel
 * deja de ser un lugar donde cargar datos** y pasa a ser una salida. Se descarga
 * cuando hace falta y siempre sale de la app, así que no hay dos sistemas que
 * puedan discrepar.
 *
 * Por eso las hojas se arman **reusando los servicios de cada pantalla**
 * (metas, préstamos, filamento, producción) en vez de repetir las consultas: si
 * el reporte hiciera sus propias cuentas, tarde o temprano diría algo distinto
 * de lo que muestra la app, que es exactamente el problema que esto resuelve.
 */
@Injectable()
export class ReportsService {
  constructor(
    private prisma: PrismaService,
    private filament: FilamentService,
    private goals: GoalsService,
    private loans: LoansService,
    private printers: PrintersService,
    private cash: CashService,
    private resultadoDeOperacion: ResultadoDeOperacionService,
  ) {}

  async workbook(organizationId: string): Promise<ExcelJS.Workbook> {
    const org = await this.prisma.organization.findFirst({ where: { id: organizationId } });
    const wb = new ExcelJS.Workbook();
    wb.creator = org?.name ?? 'Calc3D';
    wb.created = new Date();

    const [
      settings,
      ventas,
      pedidos,
      gastos,
      clientes,
      campanas,
      compras,
      prestamos,
      metas,
      recuperacion,
      produccion,
      caja,
      resultado,
    ] = await Promise.all([
      this.prisma.settings.findFirst({ where: { organizationId } }),
      this.prisma.sale.findMany({
        where: { organizationId },
        include: { client: { select: { name: true } } },
        orderBy: { date: 'asc' },
      }),
      this.prisma.order.findMany({
        where: { organizationId },
        include: { client: { select: { name: true } }, payments: true, printer: true },
        orderBy: { code: 'asc' },
      }),
      this.prisma.expense.findMany({
        where: { organizationId },
        include: {
          material: true, printer: true, component: true, campaign: true,
          // La columna "Pagado por" sale del nombre de la contraparte.
          counterparty: { select: { name: true } },
        },
        orderBy: { date: 'asc' },
      }),
      this.prisma.client.findMany({
        where: { organizationId },
        include: { orders: { select: { deliveryDate: true, lines: true } }, sales: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.campaign.findMany({ where: { organizationId }, orderBy: { startDate: 'asc' } }),
      this.filament.purchases(organizationId),
      this.loans.list(organizationId),
      this.goals.list(organizationId),
      this.printers.recovery(organizationId),
      this.printers.usage(organizationId),
      this.cash.summary(organizationId),
      // El «RESULTADO» sale de quien ya lo calcula (el Dashboard lo dibuja del
      // mismo servicio), sobre toda la historia. Ver el bloque «Resultado acumulado».
      this.resultadoDeOperacion.resultado(organizationId),
    ]);

    // "Stock mensual" muestra el ÚLTIMO MES CERRADO: un mes abierto (o reabierto
    // a medio corregir) no es un dato final.
    const mesStock = await this.filament.lastClosedMonth(organizationId);
    const stock = mesStock ? await this.filament.stock(organizationId, mesStock) : [];

    const ingresoVentas = suma(ventas.map((v) => Number(v.amount)));
    // Lo FACTURADO (el total de todos los pedidos, cotizados y cancelados
    // incluidos). NO entra en ningún ingreso ni en el resultado: se muestra
    // aparte con su propio nombre.
    const pedidosFacturados = suma(pedidos.map((p) => orderTotal(p.lines as unknown as OrderLine[])));
    const inversion = suma(gastos.filter((g) => g.isInvestment).map((g) => Number(g.amount)));

    // ---------- Resumen ----------
    const resumen = hoja(wb, 'Resumen', [{ header: 'Concepto', width: 44 }, { header: '', width: 18 }]);
    titulo(resumen, org?.name ?? 'Calc3D');
    resumen.addRow([`Generado el ${new Date().toLocaleString('es-VE')}`]).font = { italic: true, size: 9 };
    resumen.addRow([]);

    bloque(resumen, 'Resultado acumulado');
    // ⚠️ EL INGRESO ES LO COBRADO (ventas + abonos), NO LO FACTURADO. La hoja
    // sumaba el total de TODOS los pedidos —cotizados y cancelados incluidos— y
    // le sumaba un ajuste de filamento calculado sobre lo cobrado: dos
    // definiciones de ingreso dentro del mismo número. Ahora INGRESOS, gastos y
    // RESULTADO salen de `ResultadoDeOperacionService` (la tarjeta del
    // Dashboard, rango «todo»); acá no se rehace ninguna cuenta.
    dinero(resumen, 'Ventas de mostrador y encargos sueltos', ingresoVentas);
    dinero(resumen, 'Abonos cobrados de pedidos', suma([resultado.ingresos, -ingresoVentas]));
    dinero(resumen, 'INGRESOS (lo cobrado)', resultado.ingresos, true);
    dinero(resumen, 'Gastos operativos (el filamento, cuando se compra)', -suma([resultado.gastosOperativos, resultado.filamentoEnEstante]));
    // El filamento cuesta cuando se CONSUME, no cuando se compra: lo que sigue en
    // el estante se devuelve al resultado. La hoja «Gastos» no cambia: sigue
    // siendo el ledger tal cual se pagó.
    dinero(resumen, 'Filamento comprado que sigue en el estante', resultado.filamentoEnEstante);
    dinero(resumen, 'RESULTADO', resultado.utilidad, true);
    dinero(resumen, 'Inversión en equipos (aparte)', inversion);
    dinero(resumen, 'Pedidos facturados (aparte: no es lo cobrado)', pedidosFacturados);
    resumen.addRow([]);

    bloque(resumen, 'Caja y financiamiento');
    dinero(resumen, 'Saldo en caja', caja.balance.balance, true);
    dinero(resumen, `Le debe a ${caja.counterparty.name}`, caja.financing.owedToOwner);
    dinero(resumen, 'Le debe al prestamista', caja.financing.owedToLender);
    dinero(resumen, 'TOTAL POR DEVOLVER', caja.financing.totalOwed, true);
    resumen.addRow(['Detalle en la hoja Caja.']).font = { italic: true, size: 9 };
    resumen.addRow([]);

    bloque(resumen, 'Punto de equilibrio (mensual)');
    const fijos = fixedCostsTotal((settings?.fixedCosts as unknown as FixedCost[]) ?? []);
    // La cuota de cada préstamo viene en SU frecuencia; `monthlyLoanPayments`
    // la normaliza a mensual antes de sumar, que es lo que el punto de
    // equilibrio necesita.
    const cuota = monthlyLoanPayments(
      prestamos.map((l) => ({
        monthlyPayment: l.installmentTarget,
        paymentFrequency: l.paymentFrequency,
        closedAt: l.closedAt,
      })),
    );
    const niveles = breakEvenLevels({
      fixedMonthly: fijos,
      marginPct: settings?.breakEvenMarginPct ?? 0,
      loanPayment: cuota,
      equipmentReserve: settings?.equipmentReserve ?? 0,
    });
    dinero(resumen, 'Costos fijos al mes', fijos);
    resumen.addRow(['Margen de contribución', settings?.breakEvenMarginPct ?? 0]).getCell(2).numFmt = '0%';
    dinero(resumen, 'Cuota de préstamos al mes', cuota);
    dinero(resumen, 'Reserva para equipos al mes', settings?.equipmentReserve ?? 0);
    dinero(resumen, '1. No perder dinero', niveles.survive ?? 0, true);
    dinero(resumen, '2. Además pagar la cuota', niveles.withDebt ?? 0, true);
    dinero(resumen, '3. Además reservar para equipos', niveles.withReserve ?? 0, true);
    resumen.addRow([]);

    bloque(resumen, 'Reposición de equipos');
    dinero(resumen, 'Ganancia acumulada', recuperacion.accumulatedProfit);
    for (const e of recuperacion.rows) {
      dinero(resumen, `${e.name} — repuesto de ${moneda(e.cost)}`, e.recovered);
    }
    dinero(resumen, 'Capital libre', recuperacion.freeCapital, true);
    resumen.addRow([]);

    bloque(resumen, 'Filamento por marca');
    for (const m of groupPurchases(compras, 'brand')) {
      resumen.addRow([`${m.key} — ${m.rolls} rollos`, m.invested]).getCell(2).numFmt = FORMATO;
    }
    resumen.addRow([]);
    bloque(resumen, 'Filamento por color');
    for (const c of groupPurchases(compras, 'color').slice(0, 10)) {
      resumen.addRow([`${c.key} — ${c.rolls} rollos`, c.invested]).getCell(2).numFmt = FORMATO;
    }

    // ---------- Ventas ----------
    const hVentas = hoja(wb, 'Ventas', [
      { header: 'Fecha', width: 12 },
      { header: 'Tipo', width: 12 },
      { header: 'Cliente', width: 24 },
      { header: 'Monto', width: 14 },
      { header: 'Nota', width: 60 },
    ]);
    for (const v of ventas) {
      hVentas.addRow([
        fecha(v.date),
        v.kind === 'COUNTER' ? 'Mostrador' : 'Encargo',
        v.client?.name ?? '',
        Number(v.amount),
        v.note ?? '',
      ]);
    }
    totalizar(hVentas, 4);

    // ---------- Encargos (pedidos) ----------
    const hPedidos = hoja(wb, 'Encargos', [
      { header: 'N°', width: 7 },
      { header: 'Entrega', width: 12 },
      { header: 'Cliente', width: 24 },
      { header: 'Estado', width: 14 },
      { header: 'Canal', width: 12 },
      { header: 'Total', width: 12 },
      { header: 'Abonado', width: 12 },
      { header: 'Saldo', width: 12 },
      { header: 'Impresora', width: 20 },
      { header: 'Reimpresas', width: 11 },
      { header: 'Detalle', width: 50 },
    ]);
    for (const p of pedidos) {
      const lines = p.lines as unknown as OrderLine[];
      hPedidos.addRow([
        p.code,
        fecha(p.deliveryDate),
        p.client?.name ?? '',
        p.status,
        p.originChannel ?? '',
        orderTotal(lines),
        orderPaid(p.payments.map((x) => Number(x.amount))),
        orderBalance(lines, p.payments.map((x) => Number(x.amount))),
        p.printer?.name ?? '',
        p.reprints ?? '',
        lines.map((l) => `${l.quantity}× ${descripcionDeLinea(l)}`).join(' · '),
      ]);
    }
    totalizar(hPedidos, 6, 7, 8);

    // ---------- Gastos ----------
    const hGastos = hoja(wb, 'Gastos', [
      { header: 'Fecha', width: 12 },
      { header: 'Categoría', width: 14 },
      { header: 'Descripción', width: 46 },
      { header: 'Monto', width: 12 },
      { header: 'Cantidad', width: 10 },
      { header: 'Inversión', width: 10 },
      { header: 'Enlazado a', width: 28 },
      { header: 'Pagado por', width: 14 },
    ]);
    for (const g of gastos) {
      hGastos.addRow([
        fecha(g.date),
        g.category,
        g.description ?? '',
        Number(g.amount),
        g.quantity ?? '',
        g.isInvestment ? 'Sí' : '',
        g.material?.name ?? g.printer?.name ?? g.component?.name ?? g.campaign?.name ?? '',
        pagadoPor(g),
      ]);
    }
    totalizar(hGastos, 4);

    // ---------- Inventario (compras de filamento) ----------
    const hInv = hoja(wb, 'Inventario', [
      { header: 'Fecha', width: 12 },
      { header: 'Filamento', width: 30 },
      { header: 'Marca', width: 14 },
      { header: 'Tipo', width: 10 },
      { header: 'Color', width: 14 },
      { header: 'Rollos', width: 8 },
      { header: 'Total', width: 12 },
      { header: 'Por rollo', width: 12 },
      { header: 'Por gramo', width: 12 },
      { header: 'Proveedor', width: 20 },
    ]);
    for (const c of compras) {
      const fila = hInv.addRow([
        fecha(new Date(c.date)),
        c.materialName ?? '',
        c.brand ?? '',
        c.type ?? '',
        c.color ?? '',
        c.quantity,
        c.amount,
        c.costPerRoll,
        c.costPerGram,
        c.providerName ?? '',
      ]);
      // Son centavos: con dos decimales todo se vería como "$0,02".
      fila.getCell(9).numFmt = '"$"#,##0.00000';
    }
    totalizar(hInv, 6, 7);

    // ---------- Stock del mes ----------
    const hStock = hoja(wb, 'Stock mensual', [
      { header: 'Tipo', width: 10 },
      { header: 'Color', width: 16 },
      { header: 'Marca', width: 16 },
      { header: 'Estado', width: 14 },
      { header: 'Sin abrir', width: 10 },
      { header: 'En uso', width: 10 },
      { header: 'Por acabarse', width: 12 },
      { header: 'Total', width: 10 },
    ]);
    hStock.addRow([mesStock ? `Conteo cerrado de ${mesStock}` : 'Todavía no hay meses cerrados']).font = {
      italic: true,
      size: 9,
    };
    for (const r of stock) {
      hStock.addRow([
        r.type ?? '',
        r.color ?? '',
        r.brand ?? '',
        ETIQUETA_DE_ESTADO[r.status],
        r.counted ? r.sealed : '',
        r.counted ? r.inUse : '',
        r.counted ? r.running : '',
        // La hoja muestra un mes cerrado: counted siempre es true. El guard
        // queda por si cambia la fuente.
        r.counted ? stockTotal(r) : 'sin contar',
      ]);
    }

    // ---------- Clientes ----------
    const hClientes = hoja(wb, 'Clientes', [
      { header: 'Nombre', width: 26 },
      { header: 'Tipo', width: 12 },
      { header: 'Teléfono', width: 16 },
      { header: 'Ciudad', width: 18 },
      { header: 'Compras', width: 9 },
      { header: 'Total gastado', width: 14 },
      { header: 'Primera compra', width: 14 },
    ]);
    for (const c of clientes) {
      const montos = [
        ...c.sales.map((s) => Number(s.amount)),
        ...c.orders.map((o) => orderTotal(o.lines as unknown as OrderLine[])),
      ];
      const fechas = [
        ...c.sales.map((s) => s.date),
        ...c.orders.map((o) => o.deliveryDate),
      ].filter((f): f is Date => !!f);
      hClientes.addRow([
        c.name,
        c.type,
        c.phone ?? '',
        [c.municipality, c.city].filter(Boolean).join(' · '),
        montos.length,
        suma(montos),
        fechas.length ? fecha(new Date(Math.min(...fechas.map((f) => f.getTime())))) : '',
      ]);
    }
    totalizar(hClientes, 6);

    // ---------- Publicidad ----------
    const hPub = hoja(wb, 'Publicidad', [
      { header: 'Campaña', width: 34 },
      { header: 'Desde', width: 12 },
      { header: 'Estado', width: 12 },
      { header: 'Invertido', width: 12 },
      { header: 'Alcance', width: 12 },
      { header: 'Conversaciones', width: 14 },
      { header: 'Visitas al perfil', width: 14 },
      { header: 'Seguidores', width: 12 },
      { header: 'Costo por conversación', width: 20 },
    ]);
    for (const c of campanas) {
      const gasto = suma(
        gastos.filter((g) => g.campaignId === c.id).map((g) => Number(g.amount)),
      );
      hPub.addRow([
        c.name,
        fecha(c.startDate),
        c.status,
        gasto,
        c.reach ?? '',
        c.conversations ?? '',
        c.profileVisits ?? '',
        c.followers ?? '',
        c.conversations ? gasto / c.conversations : '',
      ]);
    }
    totalizar(hPub, 4);

    // ---------- Deuda ----------
    const hDeuda = hoja(wb, 'Deuda', [
      { header: 'Préstamo / Pago', width: 34 },
      { header: 'Fecha', width: 12 },
      { header: 'Monto', width: 14 },
      { header: 'Referencia', width: 30 },
      { header: 'Pagado por', width: 14 },
    ]);
    for (const l of prestamos) {
      const cab = hDeuda.addRow([
        l.name,
        '',
        l.principal,
        `Cuota objetivo ${moneda(l.installmentTarget)} ${CADA[l.paymentFrequency]}`,
      ]);
      cab.font = { bold: true };
      for (const p of l.payments) {
        /**
         * ⚠️ Una cuota ANULADA no se esconde —el historial tiene que mostrar
         * que existió y por qué se anuló— pero TAMPOCO puede verse igual que
         * una pagada: su monto no entra en el "Saldo pendiente" de abajo, así
         * que sin la marca la columna de montos no suma lo que dice el total y
         * la hoja se contradice a sí misma.
         */
        hDeuda.addRow([
          p.voidedAt ? '   pago ANULADO' : '   pago',
          fecha(new Date(p.date)),
          p.amount,
          p.voidedAt ? `ANULADA: ${p.voidReason ?? 'sin motivo'}` : (p.reference ?? ''),
          pagadoPor(p),
        ]);
      }
      /**
       * ⚠️ EL SALDO Y LO PAGADO LOS TRAE `LoansService`, ya calculados sobre
       * las cuotas VIGENTES: acá NO se recalculan.
       *
       * Hasta el 2026-10-10 esta hoja corría su propio
       * `loanBalance(l.principal, l.payments)` sobre TODAS las cuotas, anuladas
       * incluidas — una cuarta definición del mismo número, y la que decía que
       * se debía MENOS de lo que se debe. Es exactamente lo que el comentario
       * de cabecera de este archivo prohíbe: si el reporte hace sus propias
       * cuentas, termina diciendo algo distinto de lo que muestra la app.
       */
      hDeuda.addRow([
        '   Saldo pendiente',
        '',
        l.balance,
        `Pagado ${moneda(l.paid)}`,
      ]).font = { bold: true };
      hDeuda.addRow([]);
    }
    formatoDinero(hDeuda, 3);

    // ---------- Caja ----------
    const nombreContraparte = caja.counterparty.name;
    const hCaja = hoja(wb, 'Caja', [
      { header: 'Concepto', width: 46 },
      { header: 'Fecha', width: 12 },
      { header: 'Monto', width: 14 },
      { header: '', width: 14 },
      { header: '', width: 14 },
      { header: '', width: 14 },
      { header: '', width: 14 },
      { header: 'Nota / Estado', width: 40 },
    ]);
    bloque(hCaja, 'De dónde sale el saldo del negocio');
    const b = caja.balance;
    /**
     * ⚠️ **Las filas se recorren desde `CASH_SIGN`, no se escriben a mano.**
     * `Record<CashCategory, string>` obliga a que una categoría nueva de la caja
     * tenga su etiqueta acá o no compile. Con la lista a mano, una categoría
     * olvidada dejaba la hoja sumando menos de lo que dice su propio SALDO: la
     * hoja se contradice a sí misma, que es el defecto que este archivo existe
     * para no tener.
     *
     * El signo sale del mismo `CASH_SIGN` que usa el motor para armar el saldo,
     * así que la columna y el total no pueden discrepar en el sentido.
     */
    const etiquetasSaldo: Record<CashCategory, string> = {
      collected: 'Ventas cobradas',
      expenses: 'Gastos generales',
      filament: 'Filamento comprado',
      equipment: 'Equipos pagados por la caja',
      /**
       * ⚠️ **"por factura" no es un adorno**: esta línea cuenta SOLO los insumos
       * que entraron por una factura de compra. Un insumo cargado como gasto
       * directo cae en «Gastos generales», porque el motor clasifica los gastos
       * por `isFilament`/`isInvestment` y nada más. La asimetría con el
       * filamento es **deuda conocida de la fase (c)**, no diseño: reclasificar
       * movería plata entre dos filas y eso no está autorizado todavía.
       */
      consumables: 'Insumos comprados por factura',
      /**
       * ⚠️ El paréntesis dice **"por encima de lo recibido"** y no "sin
       * recibir": una factura recibida entera que se pagó de más también entra
       * acá, y una recibida a un precio menor al pedido también. «Pagado y sin
       * recibir» describiría solo una de las tres puertas.
       */
      supplierAdvances: 'Anticipos a proveedores (pagado por encima de lo recibido)',
      contributionsRefundable: `Aportes de ${nombreContraparte} (se devuelven)`,
      contributionsCapital: `Aportes de capital de ${nombreContraparte}`,
      debtRepayments: `Devoluciones a ${nombreContraparte}`,
      ownerDraws: `Retiros de ${nombreContraparte}`,
      loanPayments: 'Cuotas del préstamo pagadas por la caja',
    };
    for (const categoria of Object.keys(CASH_SIGN) as CashCategory[]) {
      const signo = CASH_SIGN[categoria];
      hCaja.addRow([
        `${etiquetasSaldo[categoria]} (${signo === 1 ? '+' : '−'})`,
        '',
        signo * b[categoria],
      ]);
    }
    hCaja.addRow(['SALDO DEL NEGOCIO', '', b.balance]).font = { bold: true };
    hCaja.addRow([]);

    bloque(hCaja, 'Conciliaciones de caja');
    hCaja.addRow([
      '', 'Fecha', 'En la cuenta', 'Personal', 'Del negocio', 'Esperado', 'Diferencia', 'Estado',
    ]).font = { bold: true };
    const ESTADO = {
      SQUARE: 'Cuadrado',
      FAVOR: 'Diferencia a favor',
      SHORT: 'Diferencia en contra',
    } as const;
    for (const c of caja.reconciliations) {
      const fila = hCaja.addRow([
        '',
        fecha(new Date(c.date)),
        c.totalUsd,
        c.personalUsd,
        c.businessActualUsd,
        c.expectedUsd,
        c.differenceUsd,
        c.status === 'VOID'
          ? 'Anulada'
          : c.adjustment
            ? `${ESTADO[c.kind]} · ajustada`
            : ESTADO[c.kind],
      ]);
      if (c.kind === 'SHORT' && c.status !== 'VOID') {
        fila.getCell(7).font = { bold: true, color: { argb: 'FFC62828' } };
      }
    }
    hCaja.addRow([
      'La cuenta está compartida: lo del negocio es el total menos lo personal declarado.',
    ]).font = { italic: true, size: 9 };
    hCaja.addRow([]);

    bloque(hCaja, `Movimientos entre el bolsillo de ${nombreContraparte} y la caja`);
    for (const m of caja.movements) {
      hCaja.addRow([
        m.concept,
        fecha(new Date(m.date)),
        m.kind === 'CONTRIBUTION' ? m.amount : -m.amount,
        m.kind === 'CONTRIBUTION' ? 'Aporte' : `Pago a ${nombreContraparte}`,
        '',
        '',
        '',
        m.note ?? '',
      ]);
    }
    hCaja.addRow([
      `Las compras que paga ${nombreContraparte} no van acá: son gastos con "Pagado por".`,
    ]).font = { italic: true, size: 9 };
    hCaja.addRow([]);

    bloque(hCaja, 'Quién puso la plata');
    hCaja.addRow(['Fuente', '', 'Puesto', 'Recuperado', 'Falta']).font = { bold: true };
    for (const r of caja.financing.rows) {
      hCaja.addRow([fuente(nombreContraparte)[r.key], '', r.put, r.recovered, r.missing]);
    }
    hCaja.addRow(['Prestamista - saldo del préstamo', '', caja.financing.owedToLender, 0, caja.financing.owedToLender]);
    hCaja.addRow(['TOTAL POR DEVOLVER', '', '', '', caja.financing.totalOwed]).font = { bold: true };
    hCaja.addRow([
      'Un pago se aplica a las deudas de la más antigua a la más reciente; lo que sobra es retiro.',
    ]).font = { italic: true, size: 9 };
    formatoDinero(hCaja, 3, 4, 5, 6, 7);

    // ---------- Metas ----------
    const hMetas = hoja(wb, 'Metas', [
      { header: 'Mes', width: 12 },
      { header: 'Meta ventas', width: 13 },
      { header: 'Ventas reales', width: 13 },
      { header: '% cumplido', width: 11 },
      { header: 'Meta encargos', width: 13 },
      { header: 'Encargos', width: 10 },
      { header: 'Meta clientes', width: 13 },
      { header: 'Clientes nuevos', width: 14 },
    ]);
    for (const m of metas.months) {
      const fila = hMetas.addRow([
        m.month,
        m.salesTarget,
        m.sales,
        m.salesProgress ?? '',
        m.ordersTarget,
        m.orders,
        m.newClientsTarget,
        m.newClients,
      ]);
      fila.getCell(4).numFmt = '0%';
    }
    formatoDinero(hMetas, 2, 3);

    // ---------- Producción ----------
    const hProd = hoja(wb, 'Producción', [
      { header: 'Impresora', width: 26 },
      { header: 'Trabajos', width: 10 },
      { header: 'Horas (contador)', width: 16 },
      { header: 'Vida útil', width: 11 },
      { header: '% usado', width: 10 },
      { header: 'Piezas medidas', width: 14 },
      { header: 'Reimpresas', width: 11 },
      { header: 'Tasa de fallos', width: 13 },
      { header: 'Repuestos', width: 12 },
      { header: 'Mant. cobrado', width: 14 },
      { header: 'Mant. por hora', width: 14 },
    ]);
    for (const p of produccion.printers) {
      const fila = hProd.addRow([
        p.name,
        p.jobs,
        p.hours,
        p.lifetimeHours,
        p.lifeUsed ?? '',
        p.pieces,
        p.reprints,
        // Sin trabajos medidos NO se escribe 0: es "sin datos".
        p.failureRate ?? 'sin datos',
        p.maintenance.spent,
        p.maintenance.charged,
        p.maintPerHour,
      ]);
      fila.getCell(5).numFmt = '0.0%';
      if (typeof p.failureRate === 'number') fila.getCell(8).numFmt = '0.0%';
    }
    formatoDinero(hProd, 9, 10);
    hProd.addRow([]);
    hProd.addRow([
      `${produccion.total.jobs - produccion.total.unmeasuredJobs} de ${produccion.total.jobs} pedidos tienen los fallos anotados.`,
    ]).font = { italic: true, size: 9 };
    hProd.addRow([
      produccion.total.printersWithoutReading > 0
        ? `${produccion.total.printersWithoutReading} impresora(s) sin ninguna lectura del contador: sus horas figuran en cero porque no se sabe.`
        : 'Las horas salen del contador de cada máquina, no de la suma de los pedidos.',
    ]).font = { italic: true, size: 9 };

    return wb;
  }
}

// ---------- Herramientas de armado ----------

const FORMATO = '"$"#,##0.00';
/** Quién puso la plata, en palabras. Sin contraparte, la puso la caja. */
const pagadoPor = (fila: { counterparty?: { name: string } | null }) =>
  fila.counterparty?.name ?? 'Negocio';
const fuente = (nombre: string) =>
  ({
    designer: `${nombre} - Diseñador`,
    purchases: `${nombre} - Compras de su bolsillo`,
    loanPayments: `${nombre} - Cuotas del préstamo`,
    equipment: `${nombre} - Equipos`,
  }) as const;
const suma = (ns: number[]) => Math.round(ns.reduce((s, n) => s + n, 0) * 100) / 100;
const moneda = (n: number) => `$${n.toFixed(2)}`;
const fecha = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : '');

/** Una hoja con su encabezado en los colores del documento. */
function hoja(wb: ExcelJS.Workbook, nombre: string, cols: { header: string; width: number }[]) {
  const ws = wb.addWorksheet(nombre);
  ws.columns = cols.map((c) => ({ header: c.header, width: c.width }));
  const cab = ws.getRow(1);
  cab.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  cab.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF001D3D' } };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  return ws;
}

function titulo(ws: ExcelJS.Worksheet, texto: string) {
  ws.addRow([texto]).font = { bold: true, size: 14 };
}

function bloque(ws: ExcelJS.Worksheet, texto: string) {
  const fila = ws.addRow([texto]);
  fila.font = { bold: true, color: { argb: 'FF003566' } };
}

function dinero(ws: ExcelJS.Worksheet, etiqueta: string, valor: number, fuerte = false) {
  // Redondeado al centavo: el formato de celda lo mostraría bien igual, pero el
  // valor crudo con ruido de coma flotante se arrastra al operar sobre él.
  const fila = ws.addRow([etiqueta, Math.round(valor * 100) / 100]);
  fila.getCell(2).numFmt = FORMATO;
  if (fuerte) fila.font = { bold: true };
}

/** Formatea como dinero columnas enteras (sin el encabezado). */
function formatoDinero(ws: ExcelJS.Worksheet, ...columnas: number[]) {
  for (const c of columnas) {
    ws.getColumn(c).numFmt = FORMATO;
    ws.getCell(1, c).numFmt = 'General';
  }
}

/** Formato de dinero + una fila TOTAL al pie, que es lo que se mira primero. */
function totalizar(ws: ExcelJS.Worksheet, ...columnas: number[]) {
  formatoDinero(ws, ...columnas);
  const ultima = ws.rowCount;
  if (ultima < 2) return;
  const fila = ws.addRow([]);
  fila.getCell(1).value = 'TOTAL';
  for (const c of columnas) {
    fila.getCell(c).value = { formula: `SUM(${letra(c)}2:${letra(c)}${ultima})` };
    fila.getCell(c).numFmt = FORMATO;
  }
  fila.font = { bold: true };
}

/** Número de columna → letra de Excel (1 = A, 27 = AA). */
function letra(n: number): string {
  let s = '';
  while (n > 0) {
    const resto = (n - 1) % 26;
    s = String.fromCharCode(65 + resto) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

@UseGuards(JwtAuthGuard)
@Controller('reports')
export class ReportsController {
  constructor(private service: ReportsService) {}

  @Get('excel.xlsx')
  async excel(@CurrentUser() user: AuthUser, @Res() res: Response) {
    const wb = await this.service.workbook(user.organizationId);
    // "Hoy" en hora de Venezuela: el servidor corre en UTC y desde las 20:00 el
    // archivo salía con la fecha de mañana.
    const nombre = `reporte-${businessDateKey(new Date())}.xlsx`;
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${nombre}"`);
    await wb.xlsx.write(res);
    res.end();
  }
}

@Module({
  imports: [FilamentModule, GoalsModule, LoansModule, PrintersModule, CashModule, ExpensesModule],
  controllers: [ReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
