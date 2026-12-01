import { ConsumoService } from './consumo.service';
import { AHORA, ORG, dia, escenarioDeInventario } from './escenario-de-inventario';
import { FilamentService } from './filament.service';

/**
 * LAS DOS LECTURAS DEL MISMO INVENTARIO TIENEN QUE DECIR LO MISMO.
 *
 * La tarjeta de Stock (`summary().valor`) y la ganancia (`ConsumoService`)
 * valúan el mismo conteo. Si una leyera los pesos congelados y la otra no, la
 * tarjeta diría que todo rollo empezado vale 0 mientras la ganancia lo cuenta:
 * el patrón de «Caja y Deuda cuentan lo mismo» de este repo.
 *
 * Números del escenario armado a mano (`escenario-de-inventario.ts`).
 */
const servicios = (b: ReturnType<typeof escenarioDeInventario>) => ({
  filamento: new FilamentService(b.prisma as never, new ConsumoService(b.prisma as never)),
  consumo: new ConsumoService(b.prisma as never),
});

describe('summary().valor lee los gramos congelados y el promedio ponderado', () => {
  it('un rollo empezado y pesado vale lo que pesa (no 0), y la tarjeta coincide con el inventario de la ganancia', async () => {
    const base = escenarioDeInventario({ pesarOctubre: true });
    const { filamento, consumo } = servicios(base);

    const r = await filamento.summary(ORG, '2026-10');

    // 4 sellados × $10 + 500 g × $10 / 1000 g = $45. Con `pesados: []` daría 40 y 1 sin pesar.
    expect(r.valor).toEqual({
      sellados: 40,
      abiertosPesados: 5,
      abiertosEstimados: 0,
      total: 45,
      rollosSinPesar: 0,
      sinPrecio: 0,
    });

    // La MISMA cifra que usa la ganancia para octubre.
    const octubre = (await consumo.mesesDeInventario(ORG, { ahora: AHORA })).find((m) => m.mes === '2026-10')!;
    const delInventario = octubre.sellados + octubre.abiertos.reduce((s, x) => s + x.valor, 0);
    expect(r.valor.total).toBe(delInventario);
  });

  it('el precio es el PROMEDIO ponderado de lo pagado, no el de la última compra', async () => {
    const base = escenarioDeInventario({ pesarOctubre: true });
    // Una compra cara en septiembre que sube el promedio: (100 + 20 + 80) / (10 + 2 + 2) ≠ $20 de la última.
    base.estado().expense.push({
      id: 'eCara', organizationId: ORG, materialId: 'm1', quantity: 2, amount: 80, date: dia('2026-09-20'),
      isInvestment: false, category: 'MATERIAL', counterpartyId: null, refundable: false, description: 'Rollo', source: 'MANUAL',
    });
    const r = await servicios(base).filamento.summary(ORG, '2026-10');

    // Hasta fin de octubre: (100 + 20 + 80 + 10) / (10 + 2 + 2 + 1) = 210 / 15 = $14 por rollo.
    // 4 sellados = $56; 500 g = $7.
    expect(r.valor).toMatchObject({ sellados: 56, abiertosPesados: 7, total: 63 });
  });

  it('un mes ABIERTO sigue sin dar valor', async () => {
    const base = escenarioDeInventario({ pesarOctubre: true });
    base.estado().stockMonth.find((m) => m.id === 'sm10')!.closedAt = null;

    const r = await servicios(base).filamento.summary(ORG, '2026-10');

    expect(r.valor.total).toBe(0);
  });
});

describe('los dos conteos de «sin pesar» coinciden', () => {
  /**
   * Datos con los tres casos que los hacían divergir: una casilla con DOS rollos
   * y uno pesado (el segundo es sin pesar), y una ficha SIN compras (sin precio).
   * `valorDelInventario` manda esos rollos a `sinPrecio` y no a `rollosSinPesar`;
   * `monthStatus` los cuenta como sin pesar. Sin pesar es un hecho de la balanza.
   */
  function conCasosDificiles() {
    const base = escenarioDeInventario({ pesarOctubre: true });
    const e = base.estado();
    // m1: la casilla pasa a tener 2 rollos, uno pesado (500 g) → 1 sin pesar.
    e.stockCount.find((c) => c.id === 'c10')!.inUse = 2;
    // m2: ficha que NUNCA se compró, con 2 rollos empezados sin pesar → 2 sin pesar (y 3 sin precio).
    e.material.push({ id: 'm2', organizationId: ORG, name: 'PETG Rojo', type: 'PETG', brand: 'Esun', color: 'Rojo', rollPrice: 18, rollGrams: 1000, status: 'ACTIVE' });
    e.stockCount.push({
      id: 'c10b', organizationId: ORG, materialId: 'm2', month: dia('2026-10-01'), sealed: 1, inUse: 2, running: 0,
      needsBrandCheck: false, inUseGramos: null, runningGramos: null,
    });
    return base;
  }

  it('monthStatus.rollosSinPesar y summary().valor.rollosSinPesar dan lo mismo sobre los mismos datos', async () => {
    const { filamento } = servicios(conCasosDificiles());

    const estado = await filamento.monthStatus(ORG, '2026-10', AHORA);
    const resumen = await filamento.summary(ORG, '2026-10');

    // 1 (el segundo rollo de m1) + 2 (los de m2) = 3, escrito en papel.
    expect(estado.rollosSinPesar).toBe(3);
    expect(resumen.valor.rollosSinPesar).toBe(estado.rollosSinPesar);
    // Y lo que no se pudo valuar por falta de precio se cuenta aparte, sin pisar lo anterior.
    expect(resumen.valor.sinPrecio).toBe(3);
  });
});

describe('reabrir un mes dice cuánto se mueve la ganancia acumulada', () => {
  function conReapertura() {
    const base = escenarioDeInventario({ pesarOctubre: true });
    (base.prisma.stockMonth as { update: unknown }).update = async ({ data }: { data: Record<string, unknown> }) =>
      Object.assign(base.estado().stockMonth.find((m) => m.id === 'sm10')!, data);
    return base;
  }

  it('reabrir octubre hace subir la ganancia lo que se consumió en octubre', async () => {
    const { filamento } = servicios(conReapertura());

    const r = await filamento.reopenMonth(ORG, { month: '2026-10' }, AHORA);

    // Con octubre cerrado hay en el estante 160 − (70 + 10 + 10) = 70. Con octubre abierto no se cuenta
    // su consumo: 160 − (70 + 10) = 80. Mientras esté abierto, la ganancia sube 10.
    expect(r.avisoDeImpacto).toEqual({ valorDelMes: 45, rollosPesadosDesbloqueados: 1, gananciaAcumuladaSeMueve: 10 });
  });

  it('el aviso es el mismo número que se ve después: la ganancia de verdad se mueve eso', async () => {
    const base = conReapertura();
    const { filamento, consumo } = servicios(base);
    const antes = await consumo.consumoEnRango(ORG, null, null, { ahora: AHORA });

    const r = await filamento.reopenMonth(ORG, { month: '2026-10' }, AHORA);
    const despues = await consumo.consumoEnRango(ORG, null, null, { ahora: AHORA });

    // La ganancia es `ingresos − gastos + filamentoEnEstante`: lo que sube es la diferencia del estante.
    expect(despues.filamentoEnEstante - antes.filamentoEnEstante).toBe(r.avisoDeImpacto.gananciaAcumuladaSeMueve);
  });
});
