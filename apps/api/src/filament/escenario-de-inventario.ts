import { baseFalsa, type BaseFalsa } from '../common/unir-fichas.fake';

/**
 * UN NEGOCIO ARMADO A MANO para probar el filamento como inventario.
 *
 * ⚠️ Los montos son de este escenario y NO de producción: el dueño carga datos
 * todos los días, y clavar acá los números reales haría que el test se rompa
 * solo mañana. Los números reales se miden contra la base, no se fijan.
 *
 * Una sola ficha (`m1`, rollos de 1000 g). Compras, USD:
 *   ago 05  10 rollos  $100   → promedio $10
 *   sep 10   2 rollos   $20   → promedio $10
 *   oct 10   1 rollo    $10   → promedio $10
 *   nov 05   3 rollos   $30   (mes ABIERTO: se queda en el estante)
 *
 * Conteo (sellados, empezados):
 *   agosto     3, 1 sin pesar          → inventario 30
 *   septiembre 4, 1 sin pesar          → inventario 40
 *   octubre    4, 1 (500 g o sin pesar)→ inventario 45 pesado / 40 sin pesar
 *
 * Y dos gastos que NO son filamento: $100 de servicios (operativo) y una
 * impresora de $500 (inversión).
 */
export const ORG = 'org-A';
export const OTRA_ORG = 'org-B';
/** El «ahora» de todos los tests: el 16/11, con noviembre abierto. */
export const AHORA = new Date('2026-11-16T12:00:00Z');
export const dia = (iso: string) => new Date(`${iso}T00:00:00Z`);

const compra = (id: string, quantity: number, amount: number, fecha: string, org = ORG) => ({
  id,
  organizationId: org,
  materialId: 'm1',
  quantity,
  amount,
  date: dia(fecha),
  isInvestment: false,
  category: 'MATERIAL',
  counterpartyId: null,
  refundable: false,
  description: 'Rollo',
  source: 'MANUAL',
});

const gastoSuelto = (id: string, amount: number, fecha: string, isInvestment: boolean, category: string) => ({
  id,
  organizationId: ORG,
  materialId: null,
  quantity: null,
  amount,
  date: dia(fecha),
  isInvestment,
  category,
  counterpartyId: null,
  refundable: false,
  description: 'Gasto',
  source: 'MANUAL',
});

const conteo = (id: string, month: string, sealed: number, inUse: number, inUseGramos: number | null) => ({
  id,
  organizationId: ORG,
  materialId: 'm1',
  month: dia(month),
  sealed,
  inUse,
  running: 0,
  needsBrandCheck: false,
  // El juego completo que congela el cierre: 700 g en la balanza − 200 g de carrete = 500 g.
  inUsePesoBalanza: inUseGramos === null ? null : inUseGramos + 200,
  inUseCarretePeso: inUseGramos === null ? null : 200,
  inUseGramos,
  runningGramos: null,
});

const cierre = (id: string, month: string, closedAt: string) => ({
  id,
  organizationId: ORG,
  month: dia(month),
  closedAt: dia(closedAt),
});

export interface OpcionesDelEscenario {
  /** Octubre cierra con el rollo empezado pesado (500 g) en vez de sin pesar. */
  pesarOctubre?: boolean;
  /** Septiembre NO se cierra (no se hizo el conteo): sus compras entran en el consumo de octubre. */
  sinSeptiembre?: boolean;
}

export function escenarioDeInventario(opciones: OpcionesDelEscenario = {}): BaseFalsa {
  const { pesarOctubre = false, sinSeptiembre = false } = opciones;
  return baseFalsa({
    material: [
      { id: 'm1', organizationId: ORG, name: 'PLA Negro', type: 'PLA', brand: 'Sunlu', color: 'Negro', rollPrice: 10, rollGrams: 1000, status: 'ACTIVE' },
    ],
    expense: [
      compra('e1', 10, 100, '2026-08-05'),
      compra('e2', 2, 20, '2026-09-10'),
      compra('e3', 1, 10, '2026-10-10'),
      compra('e4', 3, 30, '2026-11-05'),
      gastoSuelto('e5', 100, '2026-09-15', false, 'UTILITIES'),
      gastoSuelto('e6', 500, '2026-08-01', true, 'EQUIPMENT'),
      // Una compra de OTRA organización: nunca debe entrar.
      compra('eB', 99, 999, '2026-09-20', OTRA_ORG),
    ],
    stockMonth: [
      cierre('sm8', '2026-08-01', '2026-09-02'),
      ...(sinSeptiembre ? [] : [cierre('sm9', '2026-09-01', '2026-10-02')]),
      cierre('sm10', '2026-10-01', '2026-11-02'),
    ],
    stockCount: [
      conteo('c8', '2026-08-01', 3, 1, null),
      ...(sinSeptiembre ? [] : [conteo('c9', '2026-09-01', 4, 1, null)]),
      conteo('c10', '2026-10-01', 4, 1, pesarOctubre ? 500 : null),
    ],
  });
}
