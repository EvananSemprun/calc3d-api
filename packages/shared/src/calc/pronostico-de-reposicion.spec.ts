import {
  pronosticoPorColor,
  rollosEquivalentes,
  type CasillaParaPronostico,
  type FichaParaPronostico,
} from './pronostico-de-reposicion';
import { ROLLOS_SUGERIDOS, rollosParaElPedido } from './restock-order';

/**
 * REPOSICIÓN SEGÚN EL CONSUMO (fase 3 del conteo rápido). Números puestos a mano.
 */

const FR = { enUso: 0.5, porAcabarse: 0.15 };

const casilla = (p: Partial<CasillaParaPronostico> = {}): CasillaParaPronostico => ({
  materialId: 'm1',
  sealed: 0,
  inUse: 0,
  running: 0,
  ...p,
});

const ficha = (p: Partial<FichaParaPronostico> = {}): FichaParaPronostico => ({
  id: 'm1',
  type: 'PLA',
  color: 'Negro',
  rollGrams: 1000,
  ...p,
});

describe('rollosEquivalentes', () => {
  it('un sellado vale 1 rollo', () => {
    expect(rollosEquivalentes(casilla({ sealed: 3 }), 1000, FR)).toBe(3);
  });

  it('un abierto PESADO vale sus gramos / rollGrams', () => {
    expect(rollosEquivalentes(casilla({ inUse: 1, inUseGramos: 600 }), 1000, FR)).toBeCloseTo(0.6);
  });

  it('los abiertos sin pesar valen sus gramos ESTIMADOS congelados', () => {
    // 2 en uso (1 pesado a 400 g, 1 estimado en 500 g) + 1 por acabarse estimado en 150 g
    const c = casilla({ inUse: 2, inUseGramos: 400, inUseGramosEstimados: 500, running: 1, runningGramosEstimados: 150 });
    expect(rollosEquivalentes(c, 1000, FR)).toBeCloseTo(1.05);
  });

  it('un cierre VIEJO sin estimado usa la fracción de HOY', () => {
    // 2 en uso × 0.5 + 1 por acabarse × 0.15 = 1.15
    expect(rollosEquivalentes(casilla({ inUse: 2, running: 1 }), 1000, FR)).toBeCloseTo(1.15);
  });

  it('un estimado congelado en 0 (fracción 0 al cerrar) vale 0, no la fracción de hoy', () => {
    expect(rollosEquivalentes(casilla({ inUse: 1, inUseGramosEstimados: 0 }), 1000, FR)).toBe(0);
  });

  it('sin rollGrams no divide por cero: cae a la fracción', () => {
    const c = casilla({ inUse: 1, inUseGramos: 600, running: 1, runningGramosEstimados: 100 });
    expect(rollosEquivalentes(c, 0, FR)).toBeCloseTo(0.65);
  });
});

describe('pronosticoPorColor', () => {
  it('consumo = cierre anterior + compras − cierre actual, promedio de los pares', () => {
    const p = pronosticoPorColor(
      [ficha()],
      [
        { month: '2026-09', counts: [casilla({ sealed: 4 })] },
        { month: '2026-10', counts: [casilla({ sealed: 2 })] }, // 4 + 1 − 2 = 3
        { month: '2026-11', counts: [casilla({ sealed: 1, inUse: 1, inUseGramos: 600 })] }, // 2 + 0 − 1.6 = 0.4
      ],
      { '2026-10': { m1: 1 } },
      FR,
      '2026-11',
    );
    const negro = p.get('pla|negro');
    expect(negro?.meses).toBe(2);
    expect(negro?.porMes).toBeCloseTo(1.7);
    expect(negro?.quedan).toBeCloseTo(1.6);
    // 1.6 / 1.7 × 30 = 28.2 → 28
    expect(negro?.dias).toBe(28);
  });

  it('suma todas las marcas del color, también las descontinuadas', () => {
    const fichas = [ficha({ id: 'a' }), ficha({ id: 'b', color: ' negro ' })];
    const p = pronosticoPorColor(
      fichas,
      [
        { month: '2026-10', counts: [casilla({ materialId: 'a', sealed: 2 }), casilla({ materialId: 'b', sealed: 3 })] },
        { month: '2026-11', counts: [casilla({ materialId: 'a', sealed: 1 })] }, // b sin conteo = 0
      ],
      {},
      FR,
      '2026-11',
    );
    expect(p.get('pla|negro')).toEqual({ porMes: 4, meses: 1, quedan: 1, dias: 7 });
  });

  it('usa solo los ÚLTIMOS 3 consumos', () => {
    const cierres = ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11'].map((month, i) => ({
      month,
      counts: [casilla({ sealed: [20, 10, 8, 6, 4][i] })],
    }));
    const p = pronosticoPorColor([ficha()], cierres, {}, FR, '2026-11');
    // pares: 08 (10), 09 (2), 10 (2), 11 (2) → últimos 3 = 2, 2, 2
    expect(p.get('pla|negro')?.porMes).toBe(2);
    expect(p.get('pla|negro')?.meses).toBe(3);
  });

  it('dos cierres NO consecutivos no forman par', () => {
    const p = pronosticoPorColor(
      [ficha()],
      [
        { month: '2026-08', counts: [casilla({ sealed: 9 })] },
        { month: '2026-10', counts: [casilla({ sealed: 4 })] },
        { month: '2026-11', counts: [casilla({ sealed: 3 })] },
      ],
      {},
      FR,
      '2026-11',
    );
    expect(p.get('pla|negro')).toMatchObject({ porMes: 1, meses: 1 });
  });

  it('un consumo negativo (conteo raro) cuenta como 0 en el promedio, no se salta', () => {
    const p = pronosticoPorColor(
      [ficha()],
      [
        { month: '2026-09', counts: [casilla({ sealed: 4 })] },
        { month: '2026-10', counts: [casilla({ sealed: 6 })] }, // −2 → 0
        { month: '2026-11', counts: [casilla({ sealed: 2 })] }, // 4
      ],
      {},
      FR,
      '2026-11',
    );
    expect(p.get('pla|negro')).toMatchObject({ porMes: 2, meses: 2 });
  });

  it('sin ningún par de cierres no hay pronóstico', () => {
    const p = pronosticoPorColor([ficha()], [{ month: '2026-11', counts: [casilla({ sealed: 2 })] }], {}, FR, '2026-11');
    expect(p.size).toBe(0);
  });

  it('si el mes pedido no está entre los cierres, no hay pronóstico', () => {
    const p = pronosticoPorColor(
      [ficha()],
      [
        { month: '2026-09', counts: [casilla({ sealed: 4 })] },
        { month: '2026-10', counts: [casilla({ sealed: 2 })] },
      ],
      {},
      FR,
      '2026-11',
    );
    expect(p.size).toBe(0);
  });

  it('no mira cierres POSTERIORES al mes pedido', () => {
    const p = pronosticoPorColor(
      [ficha()],
      [
        { month: '2026-09', counts: [casilla({ sealed: 4 })] },
        { month: '2026-10', counts: [casilla({ sealed: 3 })] },
        { month: '2026-11', counts: [casilla({ sealed: 0 })] },
      ],
      {},
      FR,
      '2026-10',
    );
    expect(p.get('pla|negro')).toEqual({ porMes: 1, meses: 1, quedan: 3, dias: 90 });
  });

  it('un color sin consumo tiene porMes 0 y días null', () => {
    const p = pronosticoPorColor(
      [ficha()],
      [
        { month: '2026-10', counts: [casilla({ sealed: 2 })] },
        { month: '2026-11', counts: [casilla({ sealed: 2 })] },
      ],
      {},
      FR,
      '2026-11',
    );
    expect(p.get('pla|negro')).toEqual({ porMes: 0, meses: 1, quedan: 2, dias: null });
  });

  it('las compras de una ficha de OTRO color no entran', () => {
    const p = pronosticoPorColor(
      [ficha(), ficha({ id: 'b', color: 'Blanco' })],
      [
        { month: '2026-10', counts: [casilla({ sealed: 2 })] },
        { month: '2026-11', counts: [casilla({ sealed: 1 })] },
      ],
      { '2026-11': { b: 5 } },
      FR,
      '2026-11',
    );
    expect(p.get('pla|negro')?.porMes).toBe(1);
    expect(p.get('pla|blanco')?.porMes).toBe(5);
  });
});

describe('pronosticoPorColor — un color NUEVO', () => {
  // Revisión final (2026-12-01): un color comprado por primera vez en noviembre se
  // promediaba con septiembre y octubre en 0, cuando todavía no existía: 3 rollos gastados
  // daban «~1 rollo/mes» y el pedido salía corto.
  it('cuenta solo desde el primer mes en que aparece (conteo o compra)', () => {
    const p = pronosticoPorColor(
      [ficha(), ficha({ id: 'b', color: 'Blanco' })],
      [
        { month: '2026-09', counts: [casilla({ sealed: 4 })] },
        { month: '2026-10', counts: [casilla({ sealed: 3 })] },
        { month: '2026-11', counts: [casilla({ sealed: 2 })] },
      ],
      { '2026-11': { b: 3 } },
      FR,
      '2026-11',
    );
    expect(p.get('pla|blanco')).toEqual({ porMes: 3, meses: 1, quedan: 0, dias: 0 });
    expect(p.get('pla|negro')).toMatchObject({ porMes: 1, meses: 2 });
  });

  it('un color que nunca aparece no tiene pronóstico', () => {
    const p = pronosticoPorColor(
      [ficha(), ficha({ id: 'b', color: 'Blanco' })],
      [
        { month: '2026-10', counts: [casilla({ sealed: 3 })] },
        { month: '2026-11', counts: [casilla({ sealed: 2 })] },
      ],
      {},
      FR,
      '2026-11',
    );
    expect(p.has('pla|blanco')).toBe(false);
  });
});

describe('rollosParaElPedido', () => {
  it('sin pronóstico, el rollo fijo de siempre', () => {
    expect(rollosParaElPedido(null)).toBe(ROLLOS_SUGERIDOS);
    expect(rollosParaElPedido(undefined)).toBe(ROLLOS_SUGERIDOS);
  });

  it('lo que falta para un mes, redondeado hacia ARRIBA', () => {
    expect(rollosParaElPedido({ porMes: 3, meses: 3, quedan: 0.4, dias: 4 })).toBe(3);
    expect(rollosParaElPedido({ porMes: 3.2, meses: 3, quedan: 1, dias: 9 })).toBe(3);
  });

  it('nunca menos de 1', () => {
    expect(rollosParaElPedido({ porMes: 1, meses: 2, quedan: 2, dias: 60 })).toBe(1);
    expect(rollosParaElPedido({ porMes: 0, meses: 2, quedan: 0, dias: null })).toBe(1);
  });

  it('un error de coma flotante no suma un rollo de más', () => {
    // 2,14 − 1,14 en flotante da 1,0000000000000002: sin redondear, pediría 2
    expect(rollosParaElPedido({ porMes: 2.14, meses: 3, quedan: 1.14, dias: 15 })).toBe(1);
  });
});
