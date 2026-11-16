import { CashService } from '../cash/cash.service';
import { ConsumoService } from '../filament/consumo.service';
import { AHORA, ORG, escenarioDeInventario } from '../filament/escenario-de-inventario';
import { PrintersService } from './printers.module';

/**
 * LA GANANCIA ACUMULADA RESTA EL FILAMENTO CUANDO SE CONSUME, NO CUANDO SE COMPRA.
 *
 * Hasta acá cada rollo se restaba el día de la compra aunque siguiera en el
 * estante, y eso subestimaba la ganancia y frenaba la reposición de equipos.
 *
 * ⚠️ **Los montos son de un escenario armado a mano** (ver
 * `escenario-de-inventario.ts`), no de producción: el dueño carga datos todos
 * los días. Contra datos reales va la IGUALDAD, no el monto.
 *
 * Escenario: ventas $1.000. Gastos operativos $260 (de los cuales $160 son
 * filamento comprado y $100 servicios) y $500 de inversión en una impresora.
 * Ganancia con la regla VIEJA: 1.000 − 260 = $740.
 */
const GANANCIA_VIEJA = 740;

/** Una impresora de $500: la reposición se reparte con la ganancia acumulada. */
const IMPRESORA = { id: 'p1', name: 'P2S', price: '500', createdAt: dia('2026-08-01'), expenses: [] };
function dia(iso: string) {
  return new Date(`${iso}T00:00:00Z`);
}

function armar(opciones: Parameters<typeof escenarioDeInventario>[0] = {}) {
  const base = escenarioDeInventario(opciones);
  const prisma = {
    ...base.prisma,
    sale: { findMany: jest.fn().mockResolvedValue([{ amount: '1000' }]) },
    payment: { findMany: jest.fn().mockResolvedValue([]) },
    printer: { findMany: jest.fn().mockResolvedValue([IMPRESORA]) },
  };
  const consumo = new ConsumoService(prisma as never);
  // `ahora` fijo: el mes abierto no puede depender del reloj de quien corre el test.
  const alFijo = {
    consumoEnRango: (o: string, d: Date | null, h: Date | null) => consumo.consumoEnRango(o, d, h, { ahora: AHORA }),
  };
  return { base, consumo, servicio: new PrintersService(prisma as never, alFijo as never) };
}

describe('recovery(): la ganancia acumulada con el filamento como inventario', () => {
  it('SIN ajustes, la ganancia sube exactamente el inventario de hoy', async () => {
    const { consumo, servicio } = armar();

    const r = await servicio.recovery(ORG);
    const inventarioDeHoy = await consumo.inventarioActual(ORG, { ahora: AHORA });

    // ⚠️ Este «exactamente» vale PORQUE no hay ajustes (ningún rollo cambia de «sin pesar» a «pesado»).
    // Con un ajuste NO es la ley general: ver el test siguiente.
    expect(inventarioDeHoy).toBe(70); // octubre $40 + noviembre $30
    expect(r.accumulatedProfit - GANANCIA_VIEJA).toBe(inventarioDeHoy);
    expect(r.accumulatedProfit).toBe(810);
  });

  it('CON un ajuste (un rollo que pasa a pesado), sube inventario − ajuste: medir no crea plata', async () => {
    const { consumo, servicio } = armar({ pesarOctubre: true });

    const r = await servicio.recovery(ORG);
    const inventarioDeHoy = await consumo.inventarioActual(ORG, { ahora: AHORA });
    // Σ ajustes desde las ENTRADAS: el rollo de $5 estaba sin pesar en septiembre y se pesó en octubre.
    // Leerlo de la salida de `consumoPorMes` dejaría que un signo invertido cumpla la igualdad igual.
    const sumaDeAjustes = 5;

    expect(inventarioDeHoy).toBe(75); // 40 sellados + $5 del rollo pesado + 30 de noviembre
    expect(r.accumulatedProfit - GANANCIA_VIEJA).toBe(inventarioDeHoy - sumaDeAjustes);
    // La misma ganancia que sin pesar: pesar un rollo que ya estaba ahí no puede hacer ganar plata.
    expect(r.accumulatedProfit).toBe(810);
    expect(r.accumulatedProfit).not.toBe(GANANCIA_VIEJA + inventarioDeHoy); // 815: lo que daría ignorar el ajuste
  });

  it('a los gastos operativos les resta lo que sigue en el estante, y lo dice', async () => {
    const r = await armar().servicio.recovery(ORG);

    // $260 de gastos operativos − $70 todavía sin consumir.
    expect(r.filamentoEnEstante).toBe(70);
    expect(r.operatingExpenses).toBe(190);
    expect(r.income).toBe(1000);
  });

  it('la reposición de equipos usa la ganancia nueva: $810 cubren la impresora de $500 y sobran $310', async () => {
    const r = await armar().servicio.recovery(ORG);

    expect(r.rows[0]).toMatchObject({ recovered: 500 });
    expect(r.freeCapital).toBe(310);
  });

  it('un conteo con un dígito de más NO se esconde: recovery() publica el mes y por cuánto', async () => {
    const r = await armar({ sellados: 40 }).servicio.recovery(ORG);

    // La ganancia se infla (el consumo de octubre da −350): ese número es el que NO se puede mostrar sin la alarma.
    expect(r.accumulatedProfit).toBeGreaterThan(810);
    expect(r.mesesConConsumoNegativo).toEqual([{ mes: '2026-10', consumo: -350 }]);
    // El hermano: con el conteo bien, la lista viene vacía.
    expect((await armar().servicio.recovery(ORG)).mesesConConsumoNegativo).toEqual([]);
  });

  it('sin ningún conteo cerrado, todo el filamento comprado es estante', async () => {
    const { base, servicio } = armar();
    base.estado().stockMonth.length = 0;
    base.estado().stockCount.length = 0;

    const r = await servicio.recovery(ORG);

    // Los $160 de compras no se restan todavía: 1.000 − 100 de servicios.
    expect(r.accumulatedProfit).toBe(900);
  });
});

/**
 * CAJA NO CAMBIA. Se cambió una LECTURA (la ganancia acumulada y la hoja del
 * Excel), no el ledger: ninguna fila de `Expense` se reclasifica ni se marca. Si
 * alguien «arreglara» la ganancia reclasificando gastos, esto movería plata
 * entre las líneas de Caja y el spec dice que Caja no cambia.
 */
describe('Caja no cambia con la regla nueva', () => {
  /** Las tablas que lee Caja, de la misma base del escenario (más lo que Caja pide y el escenario no tiene). */
  function cajaDe(base: ReturnType<typeof escenarioDeInventario>) {
    const filtrada = (tabla: Record<string, unknown>[]) => ({
      findMany: jest.fn(async ({ where }: { where?: { organizationId?: string } } = {}) =>
        tabla.filter((f) => !where?.organizationId || f.organizationId === where.organizationId),
      ),
      findFirst: jest.fn(async ({ where }: { where?: { organizationId?: string } } = {}) =>
        tabla.find((f) => !where?.organizationId || f.organizationId === where.organizationId) ?? null,
      ),
      findUnique: jest.fn(async ({ where }: { where?: { organizationId?: string } } = {}) =>
        tabla.find((f) => !where?.organizationId || f.organizationId === where.organizationId) ?? null,
      ),
    });
    const vacia = filtrada([]);
    const prisma = {
      sale: filtrada([{ id: 'v1', organizationId: ORG, date: dia('2026-08-01'), amount: '1000', kind: 'COUNTER', note: null, source: 'MANUAL' }]),
      payment: vacia,
      expense: filtrada(base.estado().expense),
      loanPayment: vacia,
      loan: vacia,
      ownerMovement: vacia,
      debtApplication: vacia,
      cashAccount: filtrada([
        { id: 'acc1', organizationId: ORG, name: 'Binance', currency: 'USD', shared: false, sharedWithId: null, autoAttributeShortfall: false, isDefault: true },
      ]),
      cashReconciliation: vacia,
      counterparty: filtrada([{ id: 'cp1', organizationId: ORG, name: 'Propietario', kind: 'OWNER', active: true, isDefault: true }]),
      purchaseInvoicePayment: vacia,
      settings: filtrada([{ organizationId: ORG, debtApplicationOrder: 'OLDEST_FIRST' }]),
    };
    return new CashService(prisma as never);
  }

  it('datos-de-caja devuelve lo mismo con y sin conteos, y lo mismo antes y después de calcular la ganancia', async () => {
    const sinConteos = escenarioDeInventario();
    sinConteos.estado().stockMonth.length = 0;
    sinConteos.estado().stockCount.length = 0;
    const conConteos = armar({ pesarOctubre: true });

    const antes = await cajaDe(conConteos.base).summary(ORG);
    await conConteos.servicio.recovery(ORG); // la lectura que cambió
    const despues = await cajaDe(conConteos.base).summary(ORG);
    const sinInventario = await cajaDe(sinConteos).summary(ORG);

    // Número CLAVADO a mano: 1.000 vendidos − 260 de gastos operativos − 500 de la impresora = 240.
    // Si el filamento del estante se sacara de los gastos de Caja, daría 240 + 70.
    expect(antes.balance.balance).toBe(240);
    expect(despues).toEqual(antes);
    expect(sinInventario).toEqual(antes);
  });

  it('calcular la ganancia no escribe nada: ninguna fila de Expense se toca', async () => {
    const { base, servicio } = armar({ pesarOctubre: true });
    const antes = JSON.stringify(base.estado().expense);

    await servicio.recovery(ORG);

    expect(base.escrituras).toEqual([]);
    expect(JSON.stringify(base.estado().expense)).toBe(antes);
  });
});
