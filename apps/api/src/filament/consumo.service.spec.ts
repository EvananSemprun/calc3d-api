import { consumoPorMes } from '@calc3d/shared';
import { ConsumoService } from './consumo.service';
import { AHORA, ORG, OTRA_ORG, dia, escenarioDeInventario } from './escenario-de-inventario';

/**
 * EL CONSUMO DE FILAMENTO, leído de la base.
 *
 * `consumoPorMes` (shared) ya tiene sus tests con la cuenta pura. Lo que se
 * fija acá es el CABLEADO: que el servicio le entregue los meses bien armados
 * (qué compras entran en cada uno, con qué precio se valúa, qué rollos cuentan
 * como pesados) y que las preguntas de rango no inventen consumo.
 *
 * ⚠️ Los números salen del escenario armado a mano de `escenario-de-inventario`
 * (ago 70 · sep 10 · oct 10, noviembre abierto), no de producción.
 */
const servicio = (b: ReturnType<typeof escenarioDeInventario>) => new ConsumoService(b.prisma as never);

describe('ConsumoService.mesesDeInventario', () => {
  it('agosto $70 · septiembre $10 · octubre $10, y noviembre abierto $0 con sus $30 en el estante', async () => {
    const meses = await servicio(escenarioDeInventario()).mesesDeInventario(ORG, { ahora: AHORA });
    const consumo = consumoPorMes(meses);

    expect(consumo.map((c) => [c.mes, c.consumo])).toEqual([
      ['2026-08', 70], // 0 + 100 − 30
      ['2026-09', 10], // 30 + 20 − 40
      ['2026-10', 10], // 40 + 10 − 40
      ['2026-11', 0], // el mes abierto NO estima nada
    ]);
    const noviembre = consumo[3];
    expect(noviembre.compras).toBe(30);
    expect(noviembre.ajuste).toBe(0);
    // Lo comprado queda en el estante: 40 del último cierre + 30.
    expect(noviembre.inventarioFinal).toBe(70);
  });

  it('un rollo empezado pesado vale lo que pesa: 500 g a $10 el rollo de 1000 g son $5', async () => {
    const meses = await servicio(escenarioDeInventario({ pesarOctubre: true })).mesesDeInventario(ORG, { ahora: AHORA });
    const octubre = meses.find((m) => m.mes === '2026-10')!;

    expect(octubre.sellados).toBe(40);
    // La casilla `running` (vacía) también se emite: ver «un rollo que se pesó y después se TERMINÓ».
    expect(octubre.abiertos).toEqual([
      { clave: 'm1:inUse', valor: 5, presente: true, pesado: true },
      // La casilla `running` está VACÍA (`presente: false`), que NO es lo mismo que
      // «hay rollo y nadie lo pesó»: de esa diferencia depende el crédito del ajuste.
      { clave: 'm1:running', valor: 0, presente: false, pesado: false },
    ]);
  });

  it('un rollo empezado SIN pesar vale 0 y no cuenta como pesado: no se estima', async () => {
    const meses = await servicio(escenarioDeInventario()).mesesDeInventario(ORG, { ahora: AHORA });
    const octubre = meses.find((m) => m.mes === '2026-10')!;

    expect(octubre.abiertos).toEqual([
      // Hay rollo y nadie lo pesó: vale 0 pero está PRESENTE, y por eso su valor
      // perdido puede generar crédito el mes que se lo pese.
      { clave: 'm1:inUse', valor: 0, presente: true, pesado: false },
      { clave: 'm1:running', valor: 0, presente: false, pesado: false },
    ]);
  });

  it('un mes sin conteo NO pierde sus compras: entran en el consumo del siguiente cerrado', async () => {
    const meses = await servicio(escenarioDeInventario({ sinSeptiembre: true })).mesesDeInventario(ORG, { ahora: AHORA });
    const octubre = meses.find((m) => m.mes === '2026-10')!;

    // Los $20 de septiembre + los $10 de octubre.
    expect(octubre.compras).toBe(30);
    expect(consumoPorMes(meses).find((c) => c.mes === '2026-10')!.consumo).toBe(20); // 30 + 30 − 40
  });

  it('no mezcla las compras de otra organización', async () => {
    const meses = await servicio(escenarioDeInventario()).mesesDeInventario(OTRA_ORG, { ahora: AHORA });

    // Otra organización, sin cierres: todo lo suyo ($999) es estante y nada más.
    expect(meses).toHaveLength(1);
    expect(meses[0].compras).toBe(999);
    // …y el hermano alcanzable: la misma consulta desde la organización dueña ve las suyas.
    const propias = await servicio(escenarioDeInventario()).mesesDeInventario(ORG, { ahora: AHORA });
    expect(propias.reduce((s, m) => s + m.compras, 0)).toBe(160);
  });

  it('un rollo cargado como INVERSIÓN no es una compra de filamento: no está en los gastos operativos, así que no se le resta', async () => {
    const base = escenarioDeInventario();
    base.estado().expense.push({
      id: 'eInv', organizationId: ORG, materialId: 'm1', quantity: 5, amount: 50, date: dia('2026-09-12'),
      isInvestment: true, category: 'MATERIAL', counterpartyId: null, refundable: false, description: 'Rollo', source: 'MANUAL',
    });

    const meses = await servicio(base).mesesDeInventario(ORG, { ahora: AHORA });

    expect(meses.reduce((s, m) => s + m.compras, 0)).toBe(160); // y no 210
    // …y tampoco entra en el promedio: septiembre sigue valuando a $10 el rollo.
    expect(consumoPorMes(meses).find((c) => c.mes === '2026-09')!.consumo).toBe(10);
  });

  it('el mes abierto es el actual, o el siguiente al último cierre si ese es más nuevo', async () => {
    const enDiciembre = await servicio(escenarioDeInventario()).mesesDeInventario(ORG, { ahora: dia('2026-12-20') });
    const enOctubre = await servicio(escenarioDeInventario()).mesesDeInventario(ORG, { ahora: dia('2026-10-20') });

    expect(enDiciembre.at(-1)!.mes).toBe('2026-12');
    // Octubre ya está cerrado: el tramo abierto no puede llamarse igual que un mes cerrado.
    expect(enOctubre.at(-1)!.mes).toBe('2026-11');
  });
});

/**
 * EL TELESCOPADO — un chequeo del cableado, NO una prueba de la regla.
 *
 * ⚠️ `Σconsumos = compras − inventario final + Σajustes` es una **TAUTOLOGÍA
 * algebraica** de la fórmula del consumo: se cumple para CUALQUIER ajuste,
 * incluido uno roto (con el ajuste duplicado seguía dando `true`). El nombre que
 * tenía antes —«la identidad que hace que la regla esté bien»— era justamente la
 * confusión que dejó convivir el defecto con la suite en verde desde el día uno.
 *
 * Lo que sí tiene dientes acá es el **Σ ajustes clavado a mano** del `it.each`:
 * ese número sale del escenario, no de la salida del motor. Y la conducta de la
 * regla la fija la tabla de historias de rollo de
 * `packages/shared/src/calc/consumo-de-filamento.spec.ts`.
 */
describe('ConsumoService — el telescopado y el Σ ajustes del escenario', () => {
  it.each([
    ['sin pesar ningún rollo (Σ ajustes = 0)', { pesarOctubre: false }, 0],
    ['con un rollo que pasa de sin pesar a pesado (Σ ajustes = 5)', { pesarOctubre: true }, 5],
  ])('Σ ajustes da el número de papel y la suma telescopa: %s', async (_t, opciones, ajusteEsperado) => {
    const meses = await servicio(escenarioDeInventario(opciones)).mesesDeInventario(ORG, { ahora: AHORA });
    const consumos = consumoPorMes(meses);

    const sumaDeConsumos = consumos.reduce((s, c) => s + c.consumo, 0);
    const compras = meses.reduce((s, m) => s + m.compras, 0);
    const inventarioFinal = consumos.at(-1)!.inventarioFinal;
    const ajustes = consumos.reduce((s2, c) => s2 + c.ajuste, 0);

    expect(ajustes).toBe(ajusteEsperado); // el número está en papel, en la tabla del it.each
    expect(Math.round(sumaDeConsumos * 100) / 100).toBe(Math.round((compras - inventarioFinal + ajustes) * 100) / 100);
  });
});

describe('ConsumoService — un rollo que se pesó y después se TERMINÓ no se cobra dos veces', () => {
  const DICIEMBRE = dia('2026-12-20');

  it('sin pesar → pesado → terminado: el +5 de octubre se revierte en noviembre y Σ consumos = compras − inventario', async () => {
    const meses = await servicio(escenarioDeInventario({ pesarOctubre: true, terminarRollo: true })).mesesDeInventario(ORG, {
      ahora: DICIEMBRE,
    });
    const consumos = consumoPorMes(meses);

    // La casilla vacía de noviembre SE EMITE: sin la clave en los dos meses el ajuste no se revierte.
    expect(meses.find((m) => m.mes === '2026-11')!.abiertos).toEqual([
      { clave: 'm1:inUse', valor: 0, presente: false, pesado: false },
      { clave: 'm1:running', valor: 0, presente: false, pesado: false },
    ]);
    expect(consumos.slice(0, 4).map((c) => [c.mes, c.consumo, c.ajuste])).toEqual([
      ['2026-08', 70, 0],
      ['2026-09', 10, 0],
      ['2026-10', 10, 5], // 40 + 10 − 45 + 5
      ['2026-11', 0, -5], // 45 + 30 − 70 − 5: el rollo terminó y su valor ya se había consumido
    ]);

    // La igualdad ORIGINAL, sin el término de ajustes: el ciclo se cerró y los ajustes se cancelan.
    const sumaDeConsumos = consumos.reduce((s, c) => s + c.consumo, 0);
    const compras = meses.reduce((s, m) => s + m.compras, 0);
    expect(consumos.reduce((s, c) => s + c.ajuste, 0)).toBe(0);
    expect(sumaDeConsumos).toBe(compras - consumos.at(-1)!.inventarioFinal); // 90 = 160 − 70
    expect(sumaDeConsumos).toBe(90);
  });

  /**
   * EL CAMINO QUE EL ARREGLO DEL 15/11 COBRABA COMO GASTO FANTASMA.
   *
   * El rollo se abre de un sellado y se pesa en el acto: su valor NUNCA se dio por
   * perdido, así que no hay crédito que liberar y el ajuste es 0 en todos los meses.
   * Los consumos van clavados a mano desde las entradas del escenario, y el estante
   * final también (6 sellados × $10): leerlo de la salida volvería tautológico el test.
   */
  it('un rollo que se abre de un sellado y se pesa en el acto NO genera ajuste, y el estante final es el honesto', async () => {
    const ENERO = dia('2027-01-10');
    const s = servicio(escenarioDeInventario({ abreYPesaEnElActo: true }));
    const filas = await s.tablaPorMes(ORG, { ahora: ENERO });

    // I = 40, 60, 45, 62, 60. Compras por cierre: 100, 20, 10, 30, 0.
    expect(filas.map((f) => [f.mes, f.consumo, f.ajuste])).toEqual([
      ['2026-08', 60, 0], //   0 + 100 − 40
      ['2026-09', 0, 0], //   40 +  20 − 60
      ['2026-10', 25, 0], //  60 +  10 − 45  (se abre y se pesa: sin ajuste)
      ['2026-11', 13, 0], //  45 +  30 − 62  (se vuelve a pesar: sin ajuste)
      ['2026-12', 2, 0], //   62 +   0 − 60  (se termina: nada que revertir)
      ['2027-01', null, null], // el tramo abierto no estima
    ]);

    // Σ consumos = 100, y el estante honesto son los 6 sellados: $60 de $160 comprados.
    const rango = await s.consumoEnRango(ORG, null, null, { ahora: ENERO });
    expect(rango.consumo).toBe(100);
    expect(rango.filamentoEnEstante).toBe(60);
    expect(rango.mesesConConsumoNegativo).toEqual([]);
  });

  it('el hermano: mientras el rollo pesado SIGUE en el estante, el ajuste sí queda (+5) y el estante lo descuenta', async () => {
    const meses = await servicio(escenarioDeInventario({ pesarOctubre: true })).mesesDeInventario(ORG, { ahora: AHORA });

    expect(consumoPorMes(meses).reduce((s, c) => s + c.ajuste, 0)).toBe(5);
  });
});

/**
 * LA ALARMA AVISA POR LO QUE EL AJUSTE NO EXPLICA.
 *
 * ⚠️ Hasta el 16/11 `mesesConConsumoNegativo` era `consumo < 0` a secas, y con eso
 * **acusaba al dueño de un error que no cometió** en el caso más frecuente que hay:
 * un rollo migra de `inUse` a `running` cuando se vacía (el esquema define `running`
 * como «menos de un cuarto»), el crédito de `inUse` se libera de golpe y el mes sale
 * en negativo. La pantalla pintaba el cartel ROJO que dice «casi seguro es un error de
 * tipeo y el resultado queda inflado». Y había **incentivo perverso**: no pesar el
 * rollo en `running` apagaba la alarma.
 *
 * En el respaldo del 16/11 hay **23 filas con `running > 0`** y **2 migraciones ya
 * ocurridas**, así que no es hipotético. Ningún test tocaba `running` hasta ahora.
 */
describe('ConsumoService — la alarma de conteo mal tipeado no acusa a la migración de casilla', () => {
  const DICIEMBRE = dia('2026-12-20');

  it('un rollo que MIGRA de «en uso» a «por acabarse» deja el mes en negativo y NO suena la alarma', async () => {
    const s = servicio(escenarioDeInventario({ migraDeCasilla: true }));
    const filas = await s.tablaPorMes(ORG, { ahora: DICIEMBRE });

    // I = 30, 35, 32, 30. Compras por cierre: 100, 20, 0, 30 (octubre sin compras).
    // ⚠️ El mes de la migración da `consumo = compras − valor del rollo migrado`: con una
    // compra encima el negativo se tapa, y entonces el caso no se vería.
    expect(filas.map((f) => [f.mes, f.consumo, f.ajuste])).toEqual([
      ['2026-08', 70, 0], //   0 + 100 − 30
      ['2026-09', 20, 5], //  30 +  20 − 35 + 5
      ['2026-10', -2, -5], // 35 +   0 − 32 − 5  ← lo real fueron +3
      ['2026-11', 32, 0], //  32 +  30 − 30
      ['2026-12', null, null],
    ]);

    const rango = await s.consumoEnRango(ORG, null, null, { ahora: DICIEMBRE });
    // ⚠️ LO QUE SE PRUEBA: el mes ESTÁ en negativo y la alarma NO suena, porque
    // −2 − (−5) = +3: el ajuste explica la caída entera.
    expect(rango.mesesConConsumoNegativo).toEqual([]);
    // Y la plata no se mueve: Σ consumos = compras − estante.
    expect(rango.consumo).toBe(120);
    expect(rango.filamentoEnEstante).toBe(30); // 150 comprados − 120 consumidos = los 3 sellados
  });

  it('el hermano: un conteo mal tipeado SIGUE sonando (si no, la alarma estaría apagada)', async () => {
    // Un dígito de más en los sellados de octubre: 40 en vez de 4 → consumo negativo
    // sin ningún ajuste que lo explique.
    const r = await servicio(escenarioDeInventario({ sellados: 40 })).consumoEnRango(ORG, null, null, {
      ahora: AHORA,
    });

    expect(r.mesesConConsumoNegativo.map((m) => m.mes)).toEqual(['2026-10']);
    expect(r.mesesConConsumoNegativo[0].consumo).toBeLessThan(0);
  });
});

/**
 * UNA FICHA CONTADA ANTES DE SU PRIMERA COMPRA NO ES UN ROLLO PESADO.
 *
 * Sin precio no se puede valuar, así que `valorDelInventario` la manda a `sinPrecio`
 * y vale 0 — pero está **PRESENTE**, no es una casilla vacía. ⚠️ Sin el
 * `v.sinPrecio === 0` de `valuarConteo` se daría por **pesada en $0**, y entonces el
 * mes en que sí tiene precio **no generaría crédito**: su valor aparecería de la nada
 * y el consumo caería. Esa mutación no la cazaba ningún test.
 */
describe('ConsumoService — una ficha sin compra todavía vale 0 pero NO cuenta como pesada', () => {
  it('se emite presente y SIN pesar, y su primera valuación genera crédito en vez de bajar el consumo', async () => {
    const s = servicio(escenarioDeInventario({ fichaSinCompraTodavia: true }));
    const meses = await s.mesesDeInventario(ORG, { ahora: AHORA });
    const septiembre = meses.find((m) => m.mes === '2026-09')!;
    const octubre = meses.find((m) => m.mes === '2026-10')!;

    // Septiembre: la ficha está contada con 500 g y NO tiene precio → presente, sin pesar.
    expect(septiembre.abiertos).toEqual(
      expect.arrayContaining([{ clave: 'm3:inUse', valor: 0, presente: true, pesado: false }]),
    );
    // Octubre: ya tiene su compra ($8 el rollo de 1000 g) → 500 g valen $4 y sí está pesado.
    expect(octubre.abiertos).toEqual(
      expect.arrayContaining([{ clave: 'm3:inUse', valor: 4, presente: true, pesado: true }]),
    );

    const filas = await s.tablaPorMes(ORG, { ahora: AHORA });
    const oct = filas.find((f) => f.mes === '2026-10')!;
    // El crédito nace: +4 de ajuste. Sin él, los $4 aparecerían de la nada y el
    // consumo de octubre bajaría a 14 (18 − 4).
    expect(oct.ajuste).toBe(4);
    expect(oct.rollosConCreditoNuevo).toBe(1);
    expect(oct.consumo).toBe(18); // 40 + 18 − 44 + 4
    const rango = await s.consumoEnRango(ORG, null, null, { ahora: AHORA });
    expect(rango.mesesConConsumoNegativo).toEqual([]);
  });
});

describe('ConsumoService.inventarioActual', () => {
  it('es el último cierre más lo comprado después', async () => {
    // 40 (octubre, rollo sin pesar) + 30 (noviembre) = 70.
    expect(await servicio(escenarioDeInventario()).inventarioActual(ORG, { ahora: AHORA })).toBe(70);
    // Con el rollo pesado: 45 + 30.
    expect(await servicio(escenarioDeInventario({ pesarOctubre: true })).inventarioActual(ORG, { ahora: AHORA })).toBe(75);
  });

  it('sin ningún cierre, todo lo comprado es estante', async () => {
    const base = escenarioDeInventario();
    base.estado().stockMonth.length = 0;
    base.estado().stockCount.length = 0;

    expect(await servicio(base).inventarioActual(ORG, { ahora: AHORA })).toBe(160);
  });
});

describe('ConsumoService.consumoEnRango', () => {
  it('sin límites: el consumo de todos los meses cerrados y el resto en el estante', async () => {
    const r = await servicio(escenarioDeInventario()).consumoEnRango(ORG, null, null, { ahora: AHORA });

    // 70 + 10 + 10. Lo comprado: 160, de los que 90 se consumieron.
    expect(r).toEqual({ consumo: 90, filamentoEnEstante: 70, mesesConConsumoNegativo: [] });
  });

  it('con un ajuste, el estante es el inventario MENOS el ajuste: medir no crea plata', async () => {
    const r = await servicio(escenarioDeInventario({ pesarOctubre: true })).consumoEnRango(ORG, null, null, { ahora: AHORA });

    // Inventario de hoy 75, pero 5 son del rollo que recién se pesó: 160 − 90 = 70, no 75.
    expect(r).toEqual({ consumo: 90, filamentoEnEstante: 70, mesesConConsumoNegativo: [] });
  });

  it('un rango cuenta solo los meses cerrados ENTEROS adentro', async () => {
    const s = servicio(escenarioDeInventario());

    // Septiembre y octubre enteros: consumo 10 + 10. Compras del rango: 20 + 10.
    expect(await s.consumoEnRango(ORG, dia('2026-09-01'), dia('2026-10-31'), { ahora: AHORA })).toEqual({
      consumo: 20,
      filamentoEnEstante: 10,
      mesesConConsumoNegativo: [],
    });
    // Desde el 10/09 septiembre NO está entero: no se prorratea, queda en el estante.
    expect(await s.consumoEnRango(ORG, dia('2026-09-10'), dia('2026-10-31'), { ahora: AHORA })).toEqual({
      consumo: 10,
      filamentoEnEstante: 20,
      mesesConConsumoNegativo: [],
    });
    // Un rango de diez días no tiene ningún mes entero: 0 de consumo, y todo lo comprado en él en el estante.
    expect(await s.consumoEnRango(ORG, dia('2026-09-05'), dia('2026-09-15'), { ahora: AHORA })).toEqual({
      consumo: 0,
      filamentoEnEstante: 20,
      mesesConConsumoNegativo: [],
    });
  });

  it('el mes abierto nunca da consumo, aunque el rango lo cubra', async () => {
    const r = await servicio(escenarioDeInventario()).consumoEnRango(ORG, dia('2026-11-01'), dia('2026-11-30'), { ahora: AHORA });

    expect(r).toEqual({ consumo: 0, filamentoEnEstante: 30, mesesConConsumoNegativo: [] });
  });

  it('con un mes EXCLUIDO se comporta como si estuviera reabierto', async () => {
    const r = await servicio(escenarioDeInventario()).consumoEnRango(ORG, null, null, { ahora: AHORA, excluirMes: '2026-10' });

    // Agosto y septiembre: 80. Octubre ya no cuenta, así que sus compras quedan en el estante.
    expect(r).toEqual({ consumo: 80, filamentoEnEstante: 80, mesesConConsumoNegativo: [] });
  });
});

/**
 * LAS FRONTERAS DE LA VALUACIÓN. Con todo a $10 el rollo y ninguna compra en el
 * límite de un mes, nada distinguía «el promedio congelado al cierre» del de hoy
 * ni el borde exclusivo del inclusivo. Escenario `variado` (ver su comentario).
 */
describe('ConsumoService — cada mes se valúa con SU promedio', () => {
  it('agosto 95 · septiembre 10 · octubre 55: el promedio es el de cada cierre, por ficha y con borde exclusivo', async () => {
    const meses = await servicio(escenarioDeInventario({ variado: true })).mesesDeInventario(ORG, { ahora: AHORA });
    const consumo = consumoPorMes(meses);

    // Septiembre: la compra del 1/10 NO entra en su promedio ($10). Con borde inclusivo daría $11,33 y consumo 4,67.
    // Octubre: SÍ entra (180 / 16 = $11,25): 4 sellados = $45.
    // Agosto: con el promedio de HOY ($11,58) daría otro número. m2 a $25 por su cuenta, no mezclado con m1.
    expect(consumo.map((c) => [c.mes, c.consumo])).toEqual([
      ['2026-08', 95],
      ['2026-09', 10],
      ['2026-10', 55],
      ['2026-11', 0],
    ]);
    expect(meses.find((m) => m.mes === '2026-09')!.sellados).toBe(65); // 4 × $10 + 1 × $25
    expect(meses.find((m) => m.mes === '2026-10')!.sellados).toBe(70); // 4 × $11,25 + 1 × $25
  });
});

/**
 * ⚠️ UN TYPO EN EL CONTEO FABRICABA GANANCIA SIN AVISAR. Un dígito de más en los
 * sellados de octubre (4 → 40) da consumo negativo, gastos operativos negativos y
 * una impresora «ya pagada». NO se pone un tope (recortar a 0 da el dato malo por
 * bueno): se publica la ALARMA.
 */
describe('ConsumoService — consumo negativo: alarma, no tope', () => {
  it('un mes con consumo negativo se publica con su monto, y no se recorta', async () => {
    const r = await servicio(escenarioDeInventario({ sellados: 40 })).consumoEnRango(ORG, null, null, { ahora: AHORA });

    // Octubre: 40 + 10 − 400 = −350. Se ve tal cual, no se esconde en 0.
    expect(r.mesesConConsumoNegativo).toEqual([{ mes: '2026-10', consumo: -350 }]);
    expect(r.consumo).toBe(70 + 10 - 350);
  });

  it('el hermano: con el conteo bien no hay alarma', async () => {
    const r = await servicio(escenarioDeInventario()).consumoEnRango(ORG, null, null, { ahora: AHORA });

    expect(r.mesesConConsumoNegativo).toEqual([]);
  });

  it('un mes negativo fuera del rango no suena en ese rango', async () => {
    const r = await servicio(escenarioDeInventario({ sellados: 40 })).consumoEnRango(ORG, dia('2026-08-01'), dia('2026-09-30'), { ahora: AHORA });

    expect(r.mesesConConsumoNegativo).toEqual([]);
  });
});

/**
 * LA TABLA MES A MES (Filamento → Análisis).
 *
 * Es la misma `mesesDeInventario` + `consumoPorMes` que usan el Dashboard y la
 * reposición: lo que se fija es que NO rehace la cuenta y que el tramo abierto
 * no inventa consumo ni ajuste (`null`, no 0).
 */
describe('ConsumoService.tablaPorMes', () => {
  it('una fila por mes con compras, inventario, consumo y ajuste; noviembre abierto sin consumo', async () => {
    const filas = await servicio(escenarioDeInventario()).tablaPorMes(ORG, { ahora: AHORA });

    expect(filas.map((f) => [f.mes, f.abierto, f.compras, f.inventarioFinal, f.consumo, f.ajuste])).toEqual([
      ['2026-08', false, 100, 30, 70, 0],
      ['2026-09', false, 20, 40, 10, 0],
      ['2026-10', false, 10, 40, 10, 0],
      ['2026-11', true, 30, 70, null, null],
    ]);
  });

  it('el mes abierto NO inventa consumo ni ajuste: son null y no 0', async () => {
    const filas = await servicio(escenarioDeInventario({ pesarOctubre: true })).tablaPorMes(ORG, { ahora: AHORA });
    const abierto = filas.find((f) => f.abierto)!;

    expect(abierto.consumo).toBeNull();
    expect(abierto.ajuste).toBeNull();
    expect(abierto.rollosConCreditoNuevo).toBe(0);
    expect(abierto.rollosConCreditoLiberado).toBe(0);
  });

  it('un rollo que se pesó: el ajuste va APARTE (+5), cuenta el rollo, y el consumo es 10 y no 15', async () => {
    const filas = await servicio(escenarioDeInventario({ pesarOctubre: true })).tablaPorMes(ORG, { ahora: AHORA });
    const octubre = filas.find((f) => f.mes === '2026-10')!;

    expect(octubre.ajuste).toBe(5);
    expect(octubre.rollosConCreditoNuevo).toBe(1);
    expect(octubre.rollosConCreditoLiberado).toBe(0);
    // 40 + 10 − 45 + 5 = 10. Sumar el ajuste al consumo daría 15.
    expect(octubre.consumo).toBe(10);
    expect(octubre.inventarioFinal).toBe(45);
  });

  it('la suma de los consumos de la tabla ES el consumo que usa el resultado (una sola cuenta)', async () => {
    const s = servicio(escenarioDeInventario({ pesarOctubre: true }));
    const filas = await s.tablaPorMes(ORG, { ahora: AHORA });
    const rango = await s.consumoEnRango(ORG, null, null, { ahora: AHORA });

    expect(filas.reduce((t, f) => t + (f.consumo ?? 0), 0)).toBe(rango.consumo);
    expect(rango.consumo).toBe(90);
  });

  it('no mezcla las compras de otra organización', async () => {
    const filas = await servicio(escenarioDeInventario()).tablaPorMes(OTRA_ORG, { ahora: AHORA });

    expect(filas).toHaveLength(1);
    expect(filas[0].compras).toBe(999);
    // …y el hermano alcanzable: desde su organización la tabla trae sus cuatro meses.
    const propias = await servicio(escenarioDeInventario()).tablaPorMes(ORG, { ahora: AHORA });
    expect(propias).toHaveLength(4);
  });
});
