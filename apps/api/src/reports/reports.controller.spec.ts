import { ReportsController, ReportsService } from './reports.module';

/**
 * El nombre del archivo lleva la fecha de HOY en hora de Venezuela: con UTC,
 * un reporte bajado a las 22:00 del 31/08 salía fechado el 1/09.
 */
describe('ReportsController.excel — nombre del archivo', () => {
  afterEach(() => jest.useRealTimers());

  const descargar = async () => {
    const service = { workbook: jest.fn().mockResolvedValue({ xlsx: { write: jest.fn() } }) };
    const res = { setHeader: jest.fn(), end: jest.fn() };
    await new ReportsController(service as never).excel({ organizationId: 'org-A' } as never, res as never);
    return res.setHeader.mock.calls.find(([h]) => h === 'Content-Disposition')?.[1] as string;
  };

  it('a las 22:00 de Caracas del 31/08 (ya 1/09 en UTC) sale fechado el 31/08', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-09-01T02:00:00Z'));

    await expect(descargar()).resolves.toBe('attachment; filename="reporte-2026-08-31.xlsx"');
  });
});

/**
 * LA HOJA "Deuda" DEL EXCEL — y la cuarta definición del mismo saldo.
 *
 * El reporte existe para ser la SALIDA de la app, así que arma cada hoja
 * reusando los servicios de las pantallas en vez de repetir las cuentas (lo
 * dice su propio comentario de cabecera). La hoja Deuda se salía de esa regla:
 * tenía su propio `loanBalance(l.principal, l.payments)` sobre TODAS las
 * cuotas, incluidas las **anuladas**, mientras `LoansService` ya le entregaba
 * `balance` y `paid` calculados sobre las vigentes. Resultado: el Excel decía
 * que se debía MENOS de lo que se debe — el mismo defecto que tenía Caja.
 *
 * Números A MANO: capital 750, una cuota vigente de 100 y una ANULADA de 50.
 *   saldo = **650** · pagado = **$100.00**
 * El contrafáctico (la anulada contada como pagada) es **600**, que es
 * exactamente lo que devolvía antes.
 */
describe('ReportsService.workbook — la hoja Deuda no recalcula el saldo', () => {
  const pago = (id: string, amount: number, voidedAt: string | null) => ({
    id,
    date: new Date('2026-09-05').toISOString(),
    amount,
    reference: `REF-${id}`,
    counterpartyId: null,
    counterparty: null,
    accountId: null,
    generatesDebt: false,
    source: 'MANUAL',
    voidedAt,
    voidReason: voidedAt ? 'Se cargó dos veces' : null,
  });

  /** El préstamo tal como lo serializa `LoansService`: con su saldo YA hecho. */
  const prestamo = (balance: number, paid: number, pagos: ReturnType<typeof pago>[]) => ({
    id: 'p1',
    name: 'Deuda impresora P2S',
    concept: null,
    principal: 750,
    installmentTarget: 100,
    paymentFrequency: 'MONTHLY' as const,
    counterparty: { id: 'cp3', name: 'Señor Edwin', kind: 'EXTERNAL_LENDER' },
    nextDueDate: null,
    startDate: null,
    closedAt: null,
    notes: null,
    printer: null,
    payments: pagos,
    paid,
    balance,
    progress: 0,
    status: 'ACTIVO' as const,
    estimate: { atTarget: null, atActualPace: null, actualPace: null, unit: 'MONTHLY' as const },
  });

  /** Todo vacío salvo los préstamos: lo único que esta hoja tiene que decir. */
  const hojaDeuda = async (prestamos: ReturnType<typeof prestamo>[]) => {
    const vacio = { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue(null) };
    const service = new ReportsService(
      {
        organization: { findFirst: jest.fn().mockResolvedValue({ name: 'Banano Lab' }) },
        settings: { findFirst: jest.fn().mockResolvedValue(null) },
        sale: vacio, order: vacio, expense: vacio, client: vacio, campaign: vacio,
      } as never,
      { purchases: async () => [], lastClosedMonth: async () => null, stock: async () => [] } as never,
      { list: async () => ({ months: [] }) } as never,
      { list: async () => prestamos } as never,
      {
        recovery: async () => ({ accumulatedProfit: 0, filamentoEnEstante: 0, mesesConConsumoNegativo: [], rows: [], freeCapital: 0 }),
        usage: async () => ({
          printers: [],
          total: { jobs: 0, unmeasuredJobs: 0, printersWithoutReading: 0 },
        }),
      } as never,
      {
        summary: async () => ({
          balance: {
            collected: 0, expenses: 0, filament: 0, equipment: 0,
            // Las dos de la fase B: la hoja recorre `CASH_SIGN`, así que una
            // línea que falte en el mock sale como NaN en la celda.
            consumables: 0, supplierAdvances: 0,
            contributionsRefundable: 0, contributionsCapital: 0,
            debtRepayments: 0, ownerDraws: 0, loanPayments: 0, balance: 0,
          },
          counterparty: { id: 'cp1', name: 'Propietario', kind: 'OWNER' },
          financing: { rows: [], owedToOwner: 0, owedToLender: 650, totalOwed: 650, overWithdrawn: 0 },
          obligations: [],
          movements: [],
          reconciliations: [],
        }),
      } as never,
    );

    const wb = await service.workbook('org-A');
    const ws = wb.getWorksheet('Deuda')!;
    const filas: unknown[][] = [];
    ws.eachRow((r: { values: unknown }) => filas.push((r.values as unknown[]).slice(1)));
    return filas;
  };

  const vigente = () => pago('c1', 100, null);
  const anulada = () => pago('c2', 50, '2026-09-20T00:00:00.000Z');

  it('el saldo es el que trae el servicio: 650, no los 600 de recalcular', async () => {
    const filas = await hojaDeuda([prestamo(650, 100, [vigente(), anulada()])]);
    const saldo = filas.find((f) => f[0] === '   Saldo pendiente')!;

    expect(saldo[2]).toBe(650);
    expect(saldo[3]).toBe('Pagado $100.00');
  });

  /**
   * ⚠️ EL CONTRAFÁCTICO: con las dos cuotas vigentes el servicio dice 600 y la
   * hoja tiene que decir 600. Sin esto, una hoja que imprimiera siempre el
   * capital pasaría el test de arriba.
   */
  it('CONTRAFÁCTICO: si ninguna está anulada, el servicio dice 600 y la hoja también', async () => {
    const dosVigentes = [vigente(), { ...anulada(), voidedAt: null, voidReason: null }];
    const filas = await hojaDeuda([prestamo(600, 150, dosVigentes)]);
    const saldo = filas.find((f) => f[0] === '   Saldo pendiente')!;

    expect(saldo[2]).toBe(600);
    expect(saldo[3]).toBe('Pagado $150.00');
  });

  /**
   * La cuota anulada NO se esconde —el historial tiene que mostrar que
   * existió— pero tampoco puede verse igual que una pagada: su monto no está
   * en el "Saldo pendiente" de abajo, así que sin la marca la columna de montos
   * no suma lo que dice el total y la hoja se contradice a sí misma.
   */
  it('la cuota anulada sigue en la hoja, pero marcada y con su motivo', async () => {
    const filas = await hojaDeuda([prestamo(650, 100, [vigente(), anulada()])]);
    const pagos = filas.filter((f) => String(f[0]).includes('pago'));

    expect(pagos).toHaveLength(2);
    expect(pagos[0]).toMatchObject({ 0: '   pago', 3: 'REF-c1' });
    expect(pagos[1][0]).toBe('   pago ANULADO');
    expect(pagos[1][3]).toBe('ANULADA: Se cargó dos veces');
  });
});

/**
 * LA HOJA "Stock mensual" Y EL TERCER ESTADO.
 *
 * La columna Estado era `status === 'ACTIVE' ? 'Activo' : 'Descontinuado'`: con
 * un tercer valor, «solo pedido especial» salía rotulada «Descontinuado» en el
 * libro del dueño, sin que nada fallara (no es una comparación contra
 * DISCONTINUED, así que ni el compilador ni el inventario la ven).
 */
describe('ReportsService.workbook — la hoja Stock mensual distingue los tres estados', () => {
  const fila = (materialId: string, status: 'ACTIVE' | 'DISCONTINUED' | 'SOLO_PEDIDO_ESPECIAL') => ({
    materialId, name: materialId, type: 'PLA', brand: 'Creality', color: materialId, status,
    sealed: 1, inUse: 0, running: 0, total: 1, counted: true,
  });

  const columnaEstado = async () => {
    const vacio = { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue(null) };
    const service = new ReportsService(
      {
        organization: { findFirst: jest.fn().mockResolvedValue({ name: 'Banano Lab' }) },
        settings: { findFirst: jest.fn().mockResolvedValue(null) },
        sale: vacio, order: vacio, expense: vacio, client: vacio, campaign: vacio,
      } as never,
      {
        purchases: async () => [],
        lastClosedMonth: async () => '2026-10',
        stock: async () => [fila('Rojo', 'ACTIVE'), fila('Verde', 'DISCONTINUED'), fila('Azul', 'SOLO_PEDIDO_ESPECIAL')],
      } as never,
      { list: async () => ({ months: [] }) } as never,
      { list: async () => [] } as never,
      {
        recovery: async () => ({ accumulatedProfit: 0, filamentoEnEstante: 0, mesesConConsumoNegativo: [], rows: [], freeCapital: 0 }),
        usage: async () => ({ printers: [], total: { jobs: 0, unmeasuredJobs: 0, printersWithoutReading: 0 } }),
      } as never,
      {
        summary: async () => ({
          balance: {
            collected: 0, expenses: 0, filament: 0, equipment: 0, consumables: 0, supplierAdvances: 0,
            contributionsRefundable: 0, contributionsCapital: 0, debtRepayments: 0, ownerDraws: 0,
            loanPayments: 0, balance: 0,
          },
          counterparty: { id: 'cp1', name: 'Propietario', kind: 'OWNER' },
          financing: { rows: [], owedToOwner: 0, owedToLender: 0, totalOwed: 0, overWithdrawn: 0 },
          obligations: [], movements: [], reconciliations: [],
        }),
      } as never,
    );
    const ws = (await service.workbook('org-A')).getWorksheet('Stock mensual')!;
    const porColor: Record<string, unknown> = {};
    ws.eachRow((r: { values: unknown }) => {
      const v = (r.values as unknown[]).slice(1);
      porColor[String(v[1])] = v[3];
    });
    return porColor;
  };

  it('cada ficha sale con SU estado', async () => {
    const estados = await columnaEstado();

    expect(estados).toMatchObject({ Rojo: 'Activo', Verde: 'Descontinuado', Azul: 'Solo pedido especial' });
  });
});

/**
 * LA HOJA «Resumen» DEL EXCEL RESTA EL FILAMENTO CUANDO SE CONSUME.
 *
 * El reporte es la SALIDA de la app: si su RESULTADO siguiera restando cada
 * rollo el día de la compra, diría algo distinto de la ganancia acumulada que
 * muestra la app. Lo que sigue en el estante sale de `recovery()` (la misma
 * cuenta), no de una cuenta propia. La hoja «Gastos» NO cambia: es el ledger
 * tal cual se pagó.
 */
describe('Excel — hoja Resumen con el filamento como inventario', () => {
  const resumen = async (filamentoEnEstante: number) => {
    const gasto = (id: string, amount: string, isInvestment: boolean) => ({
      id, date: new Date('2026-09-01T00:00:00Z'), category: 'MATERIAL', description: 'x', amount, quantity: null,
      isInvestment, campaignId: null, material: null, printer: null, component: null, campaign: null, counterparty: null,
    });
    const filas = (rows: unknown[]) => ({ findMany: jest.fn().mockResolvedValue(rows), findFirst: jest.fn().mockResolvedValue(null) });
    const vacio = filas([]);
    const service = new ReportsService(
      {
        organization: { findFirst: jest.fn().mockResolvedValue({ name: 'Banano Lab' }) },
        settings: { findFirst: jest.fn().mockResolvedValue(null) },
        sale: filas([{ id: 's1', date: new Date('2026-09-01T00:00:00Z'), kind: 'COUNTER', amount: '1000', note: null, client: null }]),
        order: vacio,
        expense: filas([gasto('g1', '260', false), gasto('g2', '500', true)]),
        client: vacio,
        campaign: vacio,
      } as never,
      { purchases: async () => [], lastClosedMonth: async () => null, stock: async () => [] } as never,
      { list: async () => ({ months: [] }) } as never,
      { list: async () => [] } as never,
      {
        recovery: async () => ({ accumulatedProfit: 0, filamentoEnEstante, mesesConConsumoNegativo: [], rows: [], freeCapital: 0 }),
        usage: async () => ({ printers: [], total: { jobs: 0, unmeasuredJobs: 0, printersWithoutReading: 0 } }),
      } as never,
      {
        summary: async () => ({
          balance: {
            collected: 0, expenses: 0, filament: 0, equipment: 0, consumables: 0, supplierAdvances: 0,
            contributionsRefundable: 0, contributionsCapital: 0, debtRepayments: 0, ownerDraws: 0, loanPayments: 0, balance: 0,
          },
          counterparty: { id: 'cp1', name: 'Propietario', kind: 'OWNER' },
          financing: { rows: [], owedToOwner: 0, owedToLender: 0, totalOwed: 0, overWithdrawn: 0 },
          obligations: [], movements: [], reconciliations: [],
        }),
      } as never,
    );
    const wb = await service.workbook('org-A');
    const hoja: Record<string, unknown> = {};
    wb.getWorksheet('Resumen')!.eachRow((r: { values: unknown }) => {
      const v = (r.values as unknown[]).slice(1);
      hoja[String(v[0])] = v[1];
    });
    return { hoja, wb };
  };

  it('RESULTADO suma de vuelta el filamento que sigue en el estante', async () => {
    const { hoja } = await resumen(70);

    // 1.000 de ingresos − 260 de gastos operativos + 70 que todavía no se consumieron.
    expect(hoja['Filamento comprado que sigue en el estante']).toBe(70);
    expect(hoja['RESULTADO']).toBe(810);
    // Los gastos se muestran tal cual se pagaron.
    expect(hoja['Gastos operativos (el filamento, cuando se compra)']).toBe(-260);
  });

  it('CONTRAFÁCTICO: sin nada en el estante el RESULTADO es el de siempre', async () => {
    const { hoja } = await resumen(0);

    expect(hoja['RESULTADO']).toBe(740);
  });
});
