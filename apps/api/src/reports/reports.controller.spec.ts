import { ResultadoDeOperacionService } from '../expenses/resultado-de-operacion.service';
import { PrintersService } from '../printers/printers.module';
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
      { resultado: async () => ({ ingresos: 0, gastosOperativos: 0, utilidad: 0, filamentoEnEstante: 0 }) } as never,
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
      { resultado: async () => ({ ingresos: 0, gastosOperativos: 0, utilidad: 0, filamentoEnEstante: 0 }) } as never,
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
 * LA HOJA «Resumen» DEL EXCEL DICE LO MISMO QUE LA TARJETA DEL DASHBOARD.
 *
 * El `RESULTADO` del libro mezclaba dos definiciones de ingreso dentro del
 * mismo número: sumaba lo FACTURADO (el total de TODOS los pedidos, cotizados y
 * cancelados incluidos) y le sumaba un ajuste de filamento calculado sobre lo
 * COBRADO. Es la quinta vez que este repo cuenta el mismo dinero por dos
 * caminos (ver «Caja y Deuda cuentan lo mismo»).
 *
 * Acá corren las DOS lecturas sobre los MISMOS datos: el `ResultadoDeOperacionService`
 * REAL (el que dibuja el Dashboard) y el libro. Si el Excel vuelve a rehacer la
 * cuenta, discrepan.
 *
 * Números a mano:
 *   ventas 1.000 · abonos 300 (de un pedido de 800)
 *   pedidos: 800 (entregado, cobrado 300) + 500 (COTIZADO) + 400 (CANCELADO) = 1.700 facturados
 *   gastos operativos 260 · inversión 500 · filamento en el estante 70
 *   COBRADO:   1.000 + 300 − 260 + 70 = **1.110**
 *   FACTURADO: 1.000 + 1.700 − 260 + 70 = **2.510** (lo que decía el libro)
 */
describe('Excel — la hoja Resumen no rehace el resultado', () => {
  const linea = (description: string, unitPrice: number) => [{ description, quantity: 1, unit: 'u', unitPrice }];
  const pedido = (code: number, status: string, precio: number, abonos: number[]) => ({
    id: `o${code}`, code, status, deliveryDate: null, originChannel: null, reprints: null,
    lines: linea(`pedido ${code}`, precio), client: { name: 'Cliente' }, printer: null,
    payments: abonos.map((amount, i) => ({ id: `p${code}-${i}`, amount })),
  });
  const gasto = (id: string, amount: string, isInvestment: boolean) => ({
    id, date: new Date('2026-09-01T00:00:00Z'), category: 'MATERIAL', description: 'x', amount, quantity: null,
    isInvestment, campaignId: null, material: null, printer: null, component: null, campaign: null, counterparty: null,
  });

  const montar = (filamentoEnEstante: number, servicioDelResultado?: unknown, recoveryReal = false, pedidos?: unknown[]) => {
    const tabla = (rows: unknown[]) => ({ findMany: jest.fn().mockResolvedValue(rows), findFirst: jest.fn().mockResolvedValue(null) });
    const prisma = {
      organization: { findFirst: jest.fn().mockResolvedValue({ name: 'Banano Lab' }) },
      settings: { findFirst: jest.fn().mockResolvedValue(null) },
      sale: tabla([{ id: 's1', date: new Date('2026-09-01T00:00:00Z'), kind: 'COUNTER', amount: '1000', note: null, client: null }]),
      payment: tabla([{ amount: '300' }]),
      order: tabla(pedidos ?? [pedido(1, 'DELIVERED', 800, [300]), pedido(2, 'QUOTED', 500, []), pedido(3, 'CANCELLED', 400, [])]),
      // Honra el filtro de inversión, como la base: sin él el servicio vería los 500 del equipo como gasto.
      expense: {
        findMany: jest.fn(async (q?: { where?: { isInvestment?: boolean } }) =>
          [gasto('g1', '260', false), gasto('g2', '500', true)].filter((g) => q?.where?.isInvestment === false ? !g.isInvestment : true),
        ),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      client: tabla([]),
      campaign: tabla([]),
      printer: tabla([]),
    };
    // El servicio REAL del Dashboard; solo el consumo (otra clase, con sus propios tests) va de stub.
    const detalle = {
      consumo: 0, filamentoEnEstante, mesesCompletos: [], mesesSinContar: [], compradoSinContar: 0, ultimoCierre: null, mesesConConsumoNegativo: [], ajustePorMedicion: 0,
    };
    const resultado = new ResultadoDeOperacionService(prisma as never, { detalleDeRango: async () => detalle } as never);
    const service = new ReportsService(
      prisma as never,
      { purchases: async () => [], lastClosedMonth: async () => null, stock: async () => [] } as never,
      { list: async () => ({ months: [] }) } as never,
      { list: async () => [] } as never,
      {
        recovery: recoveryReal
          ? // La ganancia acumulada REAL (la de Reposición de equipos), sobre la MISMA base falsa.
            (org: string) =>
              new PrintersService(prisma as never, {
                consumoEnRango: async () => ({ filamentoEnEstante, mesesConConsumoNegativo: [] }),
              } as never).recovery(org)
          : async () => ({ accumulatedProfit: 0, filamentoEnEstante, mesesConConsumoNegativo: [], rows: [], freeCapital: 0 }),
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
      (servicioDelResultado ?? resultado) as never,
    );
    return { service, resultado };
  };

  const leerResumen = async (filamentoEnEstante: number, recoveryReal = false) => {
    const { service, resultado } = montar(filamentoEnEstante, undefined, recoveryReal);
    const wb = await service.workbook('org-A');
    const hoja: Record<string, unknown> = {};
    wb.getWorksheet('Resumen')!.eachRow((r: { values: unknown }) => {
      const v = (r.values as unknown[]).slice(1);
      hoja[String(v[0])] = v[1];
    });
    return { hoja, delDashboard: await resultado.resultado('org-A') };
  };

  it('INGRESOS y RESULTADO del libro son EXACTAMENTE los de la tarjeta del Dashboard (rango «todo»)', async () => {
    const { hoja, delDashboard } = await leerResumen(70);

    expect(hoja['INGRESOS (lo cobrado)']).toBe(delDashboard.ingresos);
    expect(hoja['RESULTADO']).toBe(delDashboard.utilidad);
    // …y los números clavados: lo cobrado, no los 2.510 de lo facturado.
    expect(delDashboard.ingresos).toBe(1300);
    expect(hoja['RESULTADO']).toBe(1110);
  });

  /**
   * RULING 66: la hoja Resumen tiene DOS filas que para el rango «todo» son EL MISMO
   * número por dos servicios distintos: `RESULTADO` (ResultadoDeOperacionService) y
   * `Ganancia acumulada` (la de Reposición de equipos, `recovery()`). Hasta acá ningún
   * test las comparaba: en el resto de este spec `recovery()` es un stub que vale 0 y
   * nadie protestaba por 1.110 contra 0. Es el patrón de «Caja y Deuda cuentan lo
   * mismo»: dos lecturas, los mismos datos. Si el dueño ve dos números con nombres
   * parecidos en la misma hoja, tienen que ser iguales (o la hoja decir por qué).
   */
  it('RESULTADO y «Ganancia acumulada» de la hoja Resumen son el mismo número (rango «todo»), por dos servicios REALES', async () => {
    const { hoja } = await leerResumen(70, true);

    expect(hoja['RESULTADO']).toBe(1110);
    expect(hoja['Ganancia acumulada']).toBe(hoja['RESULTADO']);
  });

  it('…y con el estante en 0 también (el hermano: la igualdad no depende de que haya filamento sin consumir)', async () => {
    const { hoja } = await leerResumen(0, true);

    expect(hoja['RESULTADO']).toBe(1040); // 1.300 − 260
    expect(hoja['Ganancia acumulada']).toBe(1040);
  });

  it('el filamento que sigue en el estante vuelve al resultado, y los gastos se muestran como se pagaron', async () => {
    const { hoja } = await leerResumen(70);

    expect(hoja['Filamento comprado que sigue en el estante']).toBe(70);
    expect(hoja['Gastos operativos (el filamento, cuando se compra)']).toBe(-260);
  });

  it('la hoja Encargos lleva las opciones y la nota de la línea; una línea vieja queda igual', async () => {
    const conLineas = {
      ...pedido(1, 'DELIVERED', 0, []),
      lines: [
        {
          description: 'Llaveros personalizados', quantity: 10, unit: 'u', unitPrice: 2,
          options: [{ grupo: 'Modelo', valor: 'Ficha de póker' }], customNote: 'THE MONEY BAG',
        },
        { description: 'Llaveros de Copa del Mundial', quantity: 200, unit: 'u', unitPrice: 1.85 },
      ],
    };
    const { service } = montar(0, undefined, false, [conLineas]);
    const wb = await service.workbook('org-A');
    const textos: string[] = [];
    wb.getWorksheet('Encargos')!.eachRow((r: { values: unknown }) => {
      for (const v of (r.values as unknown[]).slice(1)) if (typeof v === 'string') textos.push(v);
    });
    expect(textos).toContain(
      '10× Llaveros personalizados · Ficha de póker · "THE MONEY BAG" · 200× Llaveros de Copa del Mundial',
    );
  });

  it('los ingresos se desglosan en ventas + abonos cobrados y cuadran con el total', async () => {
    const { hoja } = await leerResumen(0);

    expect(hoja['Ventas de mostrador y encargos sueltos']).toBe(1000);
    expect(hoja['Abonos cobrados de pedidos']).toBe(300);
    expect(hoja['INGRESOS (lo cobrado)']).toBe(1300);
  });

  it('lo FACTURADO sigue en el libro con su propio nombre y NO entra en el resultado', async () => {
    const { hoja } = await leerResumen(0);

    // Total de los tres pedidos: 800 + 500 + 400. No es lo cobrado.
    expect(hoja['Pedidos facturados (aparte: no es lo cobrado)']).toBe(1700);
    expect(hoja['RESULTADO']).toBe(1040); // 1.000 + 300 − 260
  });

  /**
   * ⚠️ LA PRUEBA DE DE DÓNDE SALE EL NÚMERO. Los tests de arriba protegen la
   * DEFINICIÓN (cobrado, no facturado), pero un libro que rehiciera la cuenta
   * por su lado con la definición correcta los pasaría igual — y esa segunda
   * cuenta es la que el día de mañana se separa. Acá el servicio devuelve
   * números IMPOSIBLES (ningún dato de la base los produce): si la hoja los
   * imprime tal cual, los pidió; si da otra cosa, hizo su propia aritmética.
   */
  it('la hoja IMPRIME lo que le da el servicio (números imposibles), no su propia aritmética', async () => {
    const { service } = montar(0, {
      resultado: async () => ({ ingresos: 8888, gastosOperativos: 7777, utilidad: 4321, filamentoEnEstante: 1234 }),
    });
    const hoja: Record<string, unknown> = {};
    (await service.workbook('org-A')).getWorksheet('Resumen')!.eachRow((r: { values: unknown }) => {
      const v = (r.values as unknown[]).slice(1);
      hoja[String(v[0])] = v[1];
    });

    expect(hoja['INGRESOS (lo cobrado)']).toBe(8888);
    expect(hoja['RESULTADO']).toBe(4321);
    expect(hoja['Filamento comprado que sigue en el estante']).toBe(1234);
    // Gastos como se pagaron = gastosOperativos + lo que sigue en el estante.
    expect(hoja['Gastos operativos (el filamento, cuando se compra)']).toBe(-9011);
  });

  it('CONTRAFÁCTICO: con la definición vieja (facturado) el libro habría dicho 2.510', async () => {
    const { hoja } = await leerResumen(70);

    expect(1000 + 1700 - 260 + 70).toBe(2510);
    expect(hoja['RESULTADO']).not.toBe(2510);
  });
});
