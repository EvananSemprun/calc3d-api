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

const compra = (id: string, quantity: number, amount: number, fecha: string, org = ORG, materialId = 'm1') => ({
  id,
  organizationId: org,
  materialId,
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

const conteo = (
  id: string,
  month: string,
  sealed: number,
  inUse: number,
  inUseGramos: number | null,
  materialId = 'm1',
  /** La casilla «por acabarse»: `[rollos, gramos]`. Un rollo MIGRA acá cuando se vacía. */
  running: [number, number | null] = [0, null],
) => ({
  id,
  organizationId: ORG,
  materialId,
  month: dia(month),
  sealed,
  inUse,
  running: running[0],
  needsBrandCheck: false,
  // El juego completo que congela el cierre: 700 g en la balanza − 200 g de carrete = 500 g.
  inUsePesoBalanza: inUseGramos === null ? null : inUseGramos + 200,
  inUseCarretePeso: inUseGramos === null ? null : 200,
  inUseGramos,
  runningPesoBalanza: running[1] === null ? null : running[1] + 200,
  runningCarretePeso: running[1] === null ? null : 200,
  runningGramos: running[1],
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
  /**
   * PRECIOS QUE NO SON PLANOS, para ver las fronteras de la valuación:
   * - una compra el DÍA 1 de octubre (3 rollos, $50): el borde del mes es
   *   EXCLUSIVO, así que NO entra en el promedio de septiembre pero sí en el de octubre;
   * - una segunda ficha `m2` a $25 el rollo (2 rollos, $50, 5/08), con 1 sellado cada mes.
   * Promedios de m1: fin de agosto $10, de septiembre $10, de octubre $11,25 (180 / 16).
   * Consumo: agosto 95 · septiembre 10 · octubre 55.
   */
  variado?: boolean;
  /** Octubre con `n` sellados en vez de 4 (un dígito de más fabrica ganancia). */
  sellados?: number;
  /**
   * Noviembre SE CIERRA y el rollo empezado se TERMINÓ (0 en uso, 7 sellados: los 4 de octubre
   * más los 3 comprados el 05/11). Es el final del ciclo «sin pesar → pesado → terminado» que
   * con `pesarOctubre` deja el `+5` del ajuste sin revertir si la casilla vacía no se emite.
   * Usar con un `ahora` de diciembre.
   */
  terminarRollo?: boolean;
  /**
   * EL ROLLO SE ABRE DE UN SELLADO Y SE PESA EN EL ACTO, sin pasar nunca por «sin
   * pesar», y se pesa DOS VECES antes de terminarse. Cinco cierres (ago → dic):
   * agosto y septiembre con 0 empezados (4 y 6 sellados), octubre con 1 empezado
   * en 500 g (4 sellados), noviembre con el mismo rollo en 200 g (6 sellados) y
   * diciembre con el rollo terminado (6 sellados). Usar con un `ahora` de enero.
   *
   * ⚠️ **Las DOS mediciones son el punto**: con una sola, el ciclo del arreglo del
   * 15/11 cerraba igual y el defecto no se veía. Con dos, ese arreglo liberaba el
   * ÚLTIMO peso ($2) en vez del primero ($5) y dejaba un residuo de −$3 por ciclo,
   * recurrente. Un rollo que nunca se dio por perdido NO puede generar ajuste.
   */
  abreYPesaEnElActo?: boolean;
  /**
   * EL ROLLO MIGRA DE `inUse` A `running` AL VACIARSE, que es **el final de la vida
   * de todo rollo** (`running` es, por el esquema, «menos de un cuarto»). Cuatro
   * cierres: agosto sin pesar, septiembre pesado en 500 g ($5), octubre ya en
   * `running` con 200 g ($2) y noviembre terminado. Usar con un `ahora` de diciembre.
   *
   * ⚠️ La clave del crédito es ficha+casilla, así que al migrar el crédito de
   * `inUse` se libera de golpe (−5) aunque el rollo siga ahí: octubre marca −2
   * cuando lo real fueron **+3**. El acumulado cierra igual — lo que esto prueba es
   * que la ALARMA de conteo mal tipeado **no suena**, porque el dueño no se equivocó.
   */
  migraDeCasilla?: boolean;
  /**
   * UNA FICHA CONTADA ANTES DE SU PRIMERA COMPRA. `m3` se cuenta con 500 g en
   * septiembre, cuando todavía no tiene ninguna compra: sin precio no se puede
   * valuar, así que cae en `sinPrecio` y **no es un rollo pesado** (vale 0 y está
   * PRESENTE). Su primera compra entra en octubre, y ahí sí nace su crédito.
   *
   * ⚠️ Sin el `v.sinPrecio === 0` de `valuarConteo`, septiembre lo daría por
   * **pesado en $0** y octubre no generaría crédito: el valor aparecería de la nada.
   */
  fichaSinCompraTodavia?: boolean;
}

export function escenarioDeInventario(opciones: OpcionesDelEscenario = {}): BaseFalsa {
  const {
    pesarOctubre = false,
    sinSeptiembre = false,
    variado = false,
    sellados = 4,
    terminarRollo = false,
    abreYPesaEnElActo = false,
    migraDeCasilla = false,
    fichaSinCompraTodavia = false,
  } = opciones;
  return baseFalsa({
    material: [
      { id: 'm1', organizationId: ORG, name: 'PLA Negro', type: 'PLA', brand: 'Sunlu', color: 'Negro', rollPrice: 10, rollGrams: 1000, status: 'ACTIVE' },
      ...(variado
        ? [{ id: 'm2', organizationId: ORG, name: 'PETG Rojo', type: 'PETG', brand: 'Esun', color: 'Rojo', rollPrice: 25, rollGrams: 1000, status: 'ACTIVE' }]
        : []),
      ...(fichaSinCompraTodavia
        ? [{ id: 'm3', organizationId: ORG, name: 'TPU Blanco', type: 'TPU', brand: 'Sunlu', color: 'Blanco', rollPrice: 8, rollGrams: 1000, status: 'ACTIVE' }]
        : []),
    ],
    expense: [
      compra('e1', 10, 100, '2026-08-05'),
      compra('e2', 2, 20, '2026-09-10'),
      // ⚠️ Con `migraDeCasilla` octubre NO tiene compras, y eso es el punto: el mes
      // de la migración da `consumo = compras − valor del rollo migrado`, así que con
      // una compra de $10 encima el negativo se tapa y el caso no se vería.
      ...(migraDeCasilla ? [] : [compra('e3', 1, 10, '2026-10-10')]),
      compra('e4', 3, 30, '2026-11-05'),
      gastoSuelto('e5', 100, '2026-09-15', false, 'UTILITIES'),
      gastoSuelto('e6', 500, '2026-08-01', true, 'EQUIPMENT'),
      // Una compra de OTRA organización: nunca debe entrar.
      compra('eB', 99, 999, '2026-09-20', OTRA_ORG),
      ...(variado ? [compra('eDia1', 3, 50, '2026-10-01'), compra('eM2', 2, 50, '2026-08-05', ORG, 'm2')] : []),
      // La PRIMERA compra de m3 es de octubre: en septiembre esa ficha no tiene precio.
      ...(fichaSinCompraTodavia ? [compra('eM3', 1, 8, '2026-10-05', ORG, 'm3')] : []),
    ],
    stockMonth: [
      cierre('sm8', '2026-08-01', '2026-09-02'),
      ...(sinSeptiembre ? [] : [cierre('sm9', '2026-09-01', '2026-10-02')]),
      cierre('sm10', '2026-10-01', '2026-11-02'),
      ...(terminarRollo || abreYPesaEnElActo || migraDeCasilla ? [cierre('sm11', '2026-11-01', '2026-12-02')] : []),
      ...(abreYPesaEnElActo ? [cierre('sm12', '2026-12-01', '2027-01-02')] : []),
    ],
    stockCount: migraDeCasilla
      ? [
          conteo('c8', '2026-08-01', 3, 1, null), // abierto y sin pesar
          conteo('c9', '2026-09-01', 3, 1, 500), // pesado: $5
          // MIGRA: la casilla `inUse` queda vacía y el rollo pasa a `running` con 200 g ($2).
          conteo('c10', '2026-10-01', 3, 0, null, 'm1', [1, 200]),
          conteo('c11', '2026-11-01', 3, 0, null), // se terminó
        ]
      : abreYPesaEnElActo
      ? [
          // Nadie abrió nada hasta octubre: los rollos que quedan están sellados.
          conteo('c8', '2026-08-01', 4, 0, null),
          conteo('c9', '2026-09-01', 6, 0, null),
          conteo('c10', '2026-10-01', 4, 1, 500), // se abre uno y se pesa el MISMO mes
          conteo('c11', '2026-11-01', 6, 1, 200), // se vuelve a pesar
          conteo('c12', '2026-12-01', 6, 0, null), // y se termina
        ]
      : [
      conteo('c8', '2026-08-01', 3, 1, null),
      ...(sinSeptiembre ? [] : [conteo('c9', '2026-09-01', 4, 1, null)]),
      conteo('c10', '2026-10-01', sellados, 1, pesarOctubre ? 500 : null),
      ...(terminarRollo ? [conteo('c11', '2026-11-01', sellados + 3, 0, null)] : []),
      ...(fichaSinCompraTodavia
        ? [
            // m3 se cuenta con 500 g en septiembre, SIN compra todavía (sin precio),
            // y en octubre con los mismos 500 g, ya con su compra del 05/10.
            conteo('c9m3', '2026-09-01', 0, 1, 500, 'm3'),
            conteo('c10m3', '2026-10-01', 0, 1, 500, 'm3'),
          ]
        : []),
      ...(variado
        ? [
            conteo('c8b', '2026-08-01', 1, 0, null, 'm2'),
            ...(sinSeptiembre ? [] : [conteo('c9b', '2026-09-01', 1, 0, null, 'm2')]),
            conteo('c10b2', '2026-10-01', 1, 0, null, 'm2'),
          ]
        : []),
    ],
  });
}
