import { BadRequestException } from '@nestjs/common';
import { RangoQuerySchema } from '@calc3d/shared';
import { ConsumoService, mesesEntre } from '../filament/consumo.service';
import { AHORA, ORG, OTRA_ORG, dia, escenarioDeInventario } from '../filament/escenario-de-inventario';
import { PrintersService } from '../printers/printers.module';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ExpensesController } from './expenses.controller';
import { ResultadoDeOperacionService } from './resultado-de-operacion.service';

/**
 * EL DASHBOARD DEJA DE CALCULAR: `GET /expenses/resultado`.
 *
 * ⚠️ Los montos son de un escenario armado a mano (ver `escenario-de-inventario`),
 * no de producción. Ventas $800 (12/09) + un abono de $200 (15/10) = $1.000.
 * Gastos operativos del escenario: $260 en total ($160 de filamento comprado,
 * $100 de servicios del 15/09) y $500 de inversión que NO cuenta.
 * Consumo: agosto 70 · septiembre 10 · octubre 10; noviembre abierto con $30.
 */
type Donde = { organizationId?: string; date?: { gte?: Date; lte?: Date } };
const conFecha = (filas: { organizationId: string; date: Date; amount: string }[]) => ({
  findMany: jest.fn(async ({ where }: { where?: Donde } = {}) =>
    filas.filter(
      (f) =>
        (!where?.organizationId || f.organizationId === where.organizationId) &&
        (!where?.date?.gte || f.date >= where.date.gte) &&
        (!where?.date?.lte || f.date <= where.date.lte),
    ),
  ),
});

const IMPRESORA = { id: 'p1', name: 'P2S', price: '500', createdAt: dia('2026-08-01'), expenses: [] };

function armar(opciones: Parameters<typeof escenarioDeInventario>[0] = {}) {
  const base = escenarioDeInventario(opciones);
  const prisma = {
    ...base.prisma,
    sale: conFecha([
      { organizationId: ORG, date: dia('2026-09-12'), amount: '800' },
      // Una venta de OTRA organización: nunca debe entrar.
      { organizationId: OTRA_ORG, date: dia('2026-09-12'), amount: '5000' },
    ]),
    payment: conFecha([
      { organizationId: ORG, date: dia('2026-10-15'), amount: '200' },
      // Un abono de OTRA organización: nunca debe entrar.
      { organizationId: OTRA_ORG, date: dia('2026-10-15'), amount: '7000' },
    ]),
    printer: { findMany: jest.fn().mockResolvedValue([IMPRESORA]) },
  };
  const consumo = new ConsumoService(prisma as never);
  // `ahora` fijo: el mes abierto no puede depender del reloj de quien corre el test.
  const alFijo = {
    consumoEnRango: (o: string, d: Date | null, h: Date | null) => consumo.consumoEnRango(o, d, h, { ahora: AHORA }),
    detalleDeRango: (o: string, d: Date | null, h: Date | null) => consumo.detalleDeRango(o, d, h, { ahora: AHORA }),
  };
  return {
    base,
    resultado: new ResultadoDeOperacionService(prisma as never, alFijo as never),
    recovery: new PrintersService(prisma as never, alFijo as never),
  };
}

describe('GET /expenses/resultado', () => {
  it('un rango que cubre meses cerrados enteros cuenta su consumo, no sus compras', async () => {
    const r = await armar().resultado.resultado(ORG, '2026-09-01', '2026-10-31');

    // Gastos del rango: $20 + $10 de filamento comprado + $100 de servicios = $130.
    // Septiembre y octubre consumieron $10 cada uno: sobran $10 en el estante.
    expect(r.filamentoEnEstante).toBe(10);
    expect(r.gastosOperativos).toBe(120); // $100 de servicios + $20 consumidos
    expect(r.ingresos).toBe(1000);
    expect(r.utilidad).toBe(880);
    expect(r.mesesCompletos).toEqual(['2026-09', '2026-10']);
    expect(r.tramosSueltos).toBe(false);
    expect(r.mesesSinContar).toEqual([]);
  });

  it('un rango de diez días no prorratea: cuenta 0 de filamento y marca tramosSueltos', async () => {
    const r = await armar().resultado.resultado(ORG, '2026-09-05', '2026-09-15');

    // Entran la compra de $20 (10/09) y los $100 de servicios (15/09). Sin consumo
    // que deducir, los $20 quedan TODOS en el estante: el filamento cuenta $0.
    expect(r.filamentoEnEstante).toBe(20);
    expect(r.gastosOperativos).toBe(100);
    expect(r.ingresos).toBe(800);
    expect(r.utilidad).toBe(700);
    expect(r.mesesCompletos).toEqual([]);
    expect(r.tramosSueltos).toBe(true);
    expect(r.mesesSinContar).toEqual(['2026-09']);
  });

  // ⚠️ REGRESIÓN DE UN CUELGUE, no de una cuenta. `?to=9999-12-31` pasa el schema
  // (existe en el calendario) y el recorrido de meses CICLABA: el paso daba por
  // hecho un año de cuatro dígitos y de '9999-12' retrocedía a '1000-01'.
  // La causa raíz está cerrada (el recorrido es numérico, `mesesEntre`) y
  // `mesesEntre` tiene su propio test más abajo; este fija el comportamiento de
  // punta a punta y falla en milisegundos, no en minutos.
  it(
    'una fecha absurda (9999) no cuelga la API: los extremos se recortan a la cadena',
    async () => {
      const r = await armar().resultado.resultado(ORG, '2026-09-01', '9999-12-31');

      // Y además contesta lo mismo que «desde septiembre hasta hoy»: lo que está
      // fuera de la cadena no tiene conteos ni compras que atribuir.
      expect(r.mesesSinContar).toEqual(['2026-11']);
      expect(r.mesesCompletos).toEqual(['2026-09', '2026-10']);
    },
    5000,
  );

  it('mesesEntre no cicla ni retrocede en el borde de los cuatro dígitos', () => {
    expect(mesesEntre('9999-11', '9999-12')).toEqual(['9999-11', '9999-12']);
    expect(mesesEntre('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
    expect(mesesEntre('2026-11', '2026-10')).toEqual([]);
    // El recorrido completo del calendario: lo que antes ciclaba.
    expect(mesesEntre('0001-01', '9999-12')).toHaveLength(9999 * 12);
  });

  it('el mes entero pero SIN cerrar tampoco cuenta: sus compras quedan en el estante y lo dice', async () => {
    const r = await armar().resultado.resultado(ORG, '2026-11-01', '2026-11-30');

    expect(r.filamentoEnEstante).toBe(30);
    expect(r.gastosOperativos).toBe(0);
    expect(r.tramosSueltos).toBe(true);
    expect(r.mesesSinContar).toEqual(['2026-11']);
    expect(r.mesesCompletos).toEqual([]);
  });

  it('el total coincide con /printers/recovery para el rango «todo»', async () => {
    const { resultado, recovery } = armar();

    const r = await resultado.resultado(ORG);
    const rec = await recovery.recovery(ORG);

    // Con números clavados, no solo la igualdad: $1.000 − ($260 − $70 en el estante).
    expect(r.ingresos).toBe(1000);
    expect(r.gastosOperativos).toBe(190);
    expect(r.utilidad).toBe(810);
    expect(r.filamentoEnEstante).toBe(70);
    // Y la igualdad: son LA misma cuenta, no dos que coinciden hoy.
    expect(r.ingresos).toBe(rec.income);
    expect(r.gastosOperativos).toBe(rec.operatingExpenses);
    expect(r.utilidad).toBe(rec.accumulatedProfit);
    expect(r.filamentoEnEstante).toBe(rec.filamentoEnEstante);
  });

  it('con «todo», el tramo abierto de noviembre se dice: sus $30 siguen en el estante', async () => {
    const r = await armar().resultado.resultado(ORG);

    expect(r.mesesCompletos).toEqual(['2026-08', '2026-09', '2026-10']);
    expect(r.tramosSueltos).toBe(true);
    expect(r.mesesSinContar).toEqual(['2026-11']);
  });

  /**
   * El pie del Dashboard dice las DOS partes del estante: lo comprado sin conteo y
   * lo que quedó al último cierre. $70 = $30 de noviembre + $40 del cierre de octubre.
   */
  it('separa lo comprado sin conteo de lo que quedó al cierre', async () => {
    const r = await armar().resultado.resultado(ORG);

    expect(r.filamentoEnEstante).toBe(70);
    expect(r.compradoSinContar).toBe(30);
    expect(r.ultimoCierre).toBe('2026-10');
  });

  it('con todo el rango contado no hay compras sin contar', async () => {
    const r = await armar().resultado.resultado(ORG, '2026-09-01', '2026-10-31');

    expect(r.compradoSinContar).toBe(0);
    expect(r.ultimoCierre).toBe('2026-10');
  });

  it('un tramo de un mes YA cerrado también cuenta como sin contar, pero el último cierre lo delata', async () => {
    const r = await armar().resultado.resultado(ORG, '2026-09-05', '2026-09-15');

    expect(r.compradoSinContar).toBe(20);
    expect(r.ultimoCierre).toBe('2026-10');
  });

  it('un mes sin conteo (septiembre) lo absorbe el cierre de octubre: no queda suelto si octubre entra', async () => {
    const r = await armar({ sinSeptiembre: true }).resultado.resultado(ORG, '2026-09-01', '2026-10-31');

    expect(r.mesesCompletos).toEqual(['2026-10']);
    expect(r.mesesSinContar).toEqual([]);
    // El hermano: septiembre solo, sin octubre adentro, SÍ queda sin contar.
    const solo = await armar({ sinSeptiembre: true }).resultado.resultado(ORG, '2026-09-01', '2026-09-30');
    expect(solo.mesesSinContar).toEqual(['2026-09']);
  });

  it('un conteo con un dígito de más NO se esconde: el mes y por cuánto viajan al panel', async () => {
    const r = await armar({ sellados: 40 }).resultado.resultado(ORG);

    expect(r.mesesConConsumoNegativo).toEqual([{ mes: '2026-10', consumo: -350 }]);
    // El hermano: con el conteo bien, la lista viene vacía.
    expect((await armar().resultado.resultado(ORG)).mesesConConsumoNegativo).toEqual([]);
  });

  it('un rollo recién pesado se publica como ajuste: sube el inventario pero no es plata nueva', async () => {
    const pesado = await armar({ pesarOctubre: true }).resultado.resultado(ORG);

    // El rollo de $5 estaba sin pesar en septiembre y se pesó en octubre.
    expect(pesado.ajustePorMedicion).toBe(5);
    // Medir no crea plata: la utilidad es la misma que sin pesar.
    expect(pesado.utilidad).toBe(810);
    // El hermano: sin ningún rollo pesado el ajuste es 0.
    expect((await armar().resultado.resultado(ORG)).ajustePorMedicion).toBe(0);
  });

  it('el ajuste solo cuenta si el mes del pesaje cae adentro del rango', async () => {
    const r = await armar({ pesarOctubre: true }).resultado.resultado(ORG, '2026-08-01', '2026-09-30');

    expect(r.ajustePorMedicion).toBe(0);
  });
});

describe('qué se enciende: lo que quedó AFUERA, no el calendario', () => {
  it('un rango con compras fuera de todo mes contado dice cuál, aunque su mes sea anterior al primer cierre', async () => {
    const { base, resultado } = armar();
    // El primer cierre pasa a ser septiembre: agosto deja de tener conteo, y se agrega una compra de $40 en julio.
    const e = base.estado();
    e.stockMonth = e.stockMonth.filter((m: { id: string }) => m.id !== 'sm8');
    e.stockCount = e.stockCount.filter((c: { id: string }) => c.id !== 'c8');
    e.expense.push({ ...e.expense[0], id: 'eJul', amount: 40, date: dia('2026-07-10') });

    const r = await resultado.resultado(ORG, '2026-07-01', '2026-07-31');

    // Esos $40 salen del número (quedan en el estante): tiene que decirlo.
    expect(r.filamentoEnEstante).toBe(40);
    expect(r.tramosSueltos).toBe(true);
    expect(r.mesesSinContar).toEqual(['2026-07']);
  });

  it('un tramo suelto SIN compras adentro no avisa de la nada', async () => {
    // 11–30 de septiembre: no es un mes entero, pero la compra de septiembre fue el día 10 (afuera del rango).
    const r = await armar().resultado.resultado(ORG, '2026-09-11', '2026-09-30');

    expect(r.filamentoEnEstante).toBe(0);
    expect(r.tramosSueltos).toBe(false);
    expect(r.mesesSinContar).toEqual([]);
  });

  it('tramosSueltos y mesesSinContar salen del mismo dato: nunca uno sin el otro', async () => {
    for (const [d, h] of [
      ['2026-09-05', '2026-09-15'],
      ['2026-09-11', '2026-09-30'],
      ['2026-11-01', '2026-11-30'],
      ['2026-09-01', '2026-10-31'],
    ] as const) {
      const r = await armar().resultado.resultado(ORG, d, h);
      expect(r.tramosSueltos).toBe(r.mesesSinContar.length > 0);
    }
  });
});

describe('la ruta', () => {
  it('es GET /expenses/resultado y rechaza un día que no existe (la lista salía mal filtrada sin avisar)', () => {
    expect(Reflect.getMetadata('path', ExpensesController.prototype.resultado)).toBe('resultado');
    const pipe = new ZodValidationPipe(RangoQuerySchema);
    expect(() => pipe.transform({ from: '2026-02-30' })).toThrow(BadRequestException);
    expect(() => pipe.transform({ from: '2026-02-01', to: '2026-02-28' })).not.toThrow();
  });
});
