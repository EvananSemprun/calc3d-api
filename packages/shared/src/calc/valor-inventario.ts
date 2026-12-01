import { D, sum, toMoney } from './money';

/**
 * CUÁNTO VALE EN DINERO EL FILAMENTO QUE QUEDA.
 *
 * Un rollo sellado vale el promedio entero; uno empezado vale lo que pesa en la
 * balanza. Hasta la fase 2 del conteo rápido (2026-12-01) la regla del dueño era
 * «ante la falta de un dato, vale 0; nunca se estima», y un rollo abierto que
 * nadie pesó valía $0: el inventario de noviembre decía $175 con 20 rollos
 * abiertos en el estante.
 *
 * ⚠️ **Esa regla se revirtió SOLO para los rollos abiertos sin pesar** (decisión
 * del dueño, 2026-11-30): se ESTIMAN con una fracción del rollo por casilla (en
 * uso 50 %, por acabarse 15 %, editables en Configuración) y los gramos estimados
 * se CONGELAN en el conteo al cerrar (`gramosEstimados`), para que mover el % no
 * cambie un mes ya cerrado. El peso, si está, manda. Una ficha sin ninguna compra
 * válida sigue SIN precio y sigue avisándose: eso no se estima.
 *
 * Lo que no se pudo medir no desaparece en silencio: `rollosSinPesar` sigue
 * contando los abiertos sin balanza (ahora «estimados, no pesados») y `sinPrecio`
 * los que no tienen con qué valuarse.
 *
 * El precio de un rollo es el PROMEDIO PONDERADO de lo que se pagó
 * (`promedioPorFicha`), no el de la última compra: esto es lo que cuesta lo que
 * tienes, no lo que costaría reponerlo.
 */

/** Fracciones por defecto del rollo que se estima por casilla abierta sin pesar. */
export const FRACCION_ESTIMADA_EN_USO = 0.5;
export const FRACCION_ESTIMADA_POR_ACABARSE = 0.15;

/**
 * Gramos ESTIMADOS de una casilla abierta, los que se congelan al cerrar.
 *
 * Una casilla admite pesar UN rollo: si está pesada, se estiman los demás
 * (`rollos − 1`). `null` = no hay nada que estimar: casilla vacía, su único rollo
 * pesado, o fracción / rollo en 0 (ahí la casilla queda «sin valor», como un
 * cierre viejo, y no «estimada en 0»: así el consumo no la lee como una medición).
 */
export function gramosEstimadosDeCasilla(
  rollos: number,
  pesado: boolean,
  fraccion: number,
  gramosDelRollo: number,
): number | null {
  const sinPesar = rollos - (pesado ? 1 : 0);
  if (sinPesar <= 0 || !(fraccion > 0) || !(gramosDelRollo > 0)) return null;
  return Math.round(D(sinPesar).times(fraccion).times(gramosDelRollo).toNumber());
}

export interface CompraParaPromedio {
  materialId: string;
  amount: number;
  /** Rollos comprados. `null` = la compra no dice cuántos. */
  quantity: number | null;
  date: Date;
}

/**
 * PRECIO PROMEDIO DE UN ROLLO por ficha, solo con compras ANTERIORES a `hasta`.
 *
 * Es `suma(monto) / suma(rollos)`, NO el promedio de los precios unitarios:
 * $40 por 2 rollos y $22 por 1 dan $20,67 (62 / 3), y promediar los unitarios
 * (20 y 22) daría $21,00, que ignora que de uno compraste el doble.
 *
 * Qué compra NO entra (exactamente estas dos, y ninguna regla de atípicos):
 * - `amount <= 0`: «no hay precio». Es la misma exclusión del precio por tipo
 *   (`filament-type-price.ts`, regla 1): el rollo regalado es un gasto
 *   verdadero pero no una señal de precio, y no es «sospechosamente barato»;
 *   una regla de atípicos borraría también al PLA PURE a $13, que es un dato
 *   real.
 * - `quantity` nula o `<= 0`: no se sabe a cuántos rollos corresponde ese
 *   monto, y sumarlo inflaría el costo por rollo (o dividiría por cero).
 *
 * `hasta` es un límite EXCLUSIVO (`date < hasta`): quien quiera todo un mes
 * pasa el día 1 del mes SIGUIENTE; con el último día del mes pierde las
 * compras de ese día.
 *
 * Una ficha sin ninguna compra válida NO aparece en el mapa: «no hay promedio»
 * no es «vale 0».
 */
export function promedioPorFicha(
  compras: CompraParaPromedio[],
  hasta: Date,
): Map<string, number> {
  const montos = new Map<string, ReturnType<typeof D>[]>();
  const rollos = new Map<string, ReturnType<typeof D>[]>();

  for (const c of compras) {
    if (!(c.date.getTime() < hasta.getTime())) continue;
    if (!(c.amount > 0)) continue;
    if (c.quantity === null || !(c.quantity > 0)) continue;
    montos.set(c.materialId, [...(montos.get(c.materialId) ?? []), D(c.amount)]);
    rollos.set(c.materialId, [...(rollos.get(c.materialId) ?? []), D(c.quantity)]);
  }

  const promedios = new Map<string, number>();
  for (const [materialId, lista] of montos) {
    promedios.set(materialId, toMoney(sum(lista).div(sum(rollos.get(materialId) ?? []))));
  }
  return promedios;
}

/** Un rollo abierto que SÍ se pesó: lo que marca la balanza y lo que pesa el carrete vacío. */
export interface RolloPesado {
  pesoEnBalanza: number;
  pesoDelCarrete: number;
}

export interface FichaValorizable {
  materialId: string;
  /** Rollos sellados (valen el promedio entero). */
  sealed: number;
  /** Rollos abiertos que nadie pesó. Valen lo ESTIMADO (`gramosEstimados`), o 0 sin él. */
  abiertosSinPesar: number;
  /**
   * Gramos estimados congelados de los abiertos sin pesar de la ficha (fase 2).
   * Ausente o 0 = cierre viejo o nada que estimar: esos rollos valen 0, como antes.
   */
  gramosEstimados?: number;
  pesados: RolloPesado[];
  /**
   * Promedio de un rollo entero (`promedioPorFicha`). `null` = ninguna compra
   * válida: no hay precio con que valuar y sus rollos van a `sinPrecio`.
   */
  promedioDelRollo: number | null;
  /** Gramos de filamento de un rollo nuevo. */
  gramosDelRollo: number;
}

export interface ValorDelInventario {
  sellados: number;
  abiertosPesados: number;
  /** Lo que valen los abiertos sin pesar por su estimado congelado (fase 2). */
  abiertosEstimados: number;
  total: number;
  /** ROLLOS (no dinero) abiertos sin un peso utilizable: valen su estimado, o 0 si no lo hay. */
  rollosSinPesar: number;
  /** ROLLOS (no dinero) que no se pudieron valorar por no tener precio. */
  sinPrecio: number;
}

export function valorDelInventario(fichas: FichaValorizable[]): ValorDelInventario {
  const sellados = [];
  const abiertos = [];
  const estimados = [];
  let rollosSinPesar = 0;
  let sinPrecio = 0;

  for (const f of fichas) {
    if (f.promedioDelRollo === null) {
      sinPrecio += f.sealed + f.abiertosSinPesar + f.pesados.length;
      continue;
    }
    const promedio = D(f.promedioDelRollo);
    sellados.push(promedio.times(f.sealed));
    rollosSinPesar += f.abiertosSinPesar;
    if ((f.gramosEstimados ?? 0) > 0 && f.gramosDelRollo > 0) {
      estimados.push(D(f.gramosEstimados as number).times(promedio).div(f.gramosDelRollo));
    }

    for (const r of f.pesados) {
      const neto = D(r.pesoEnBalanza).minus(r.pesoDelCarrete);
      // TRES casos, y cada uno tiene su test:
      // 1. Neto NEGATIVO (balanza por debajo del carrete) o `gramosDelRollo <= 0`:
      //    dato ROTO. No es un rollo vacío ni uno medido; se trata como SIN PESAR
      //    (vale 0 y se avisa). Recortar con un máximo lo daría por bien medido y
      //    el dueño nunca vería el aviso.
      // 2. Neto EXACTAMENTE 0: es un DATO, no una ausencia. Un carrete
      //    legítimamente vacío vale 0 y está medido; si contara como sin pesar, el
      //    aviso sonaría para siempre con todo bien y el dueño no podría limpiarlo.
      //    El riesgo (tipear el peso del carrete en la casilla de la balanza) se
      //    ataja en la pantalla, donde está quien tipea (Tarea 6), no acá.
      // 3. Neto MAYOR que `gramosDelRollo`: NO se recorta. Vale lo que pesa
      //    (recortar sería estimar, y hay rollos reales de 1,02 kg); el aviso de
      //    «peso mayor que rollo lleno + carrete» lo emite el cierre (Tarea 4).
      //    No «arreglar» el recorte aquí.
      if (neto.isNegative() || !(f.gramosDelRollo > 0)) {
        rollosSinPesar += 1;
        continue;
      }
      abiertos.push(neto.times(promedio).div(f.gramosDelRollo));
    }
  }

  const vSellados = sum(sellados);
  const vAbiertos = sum(abiertos);
  const vEstimados = sum(estimados);
  return {
    sellados: toMoney(vSellados),
    abiertosPesados: toMoney(vAbiertos),
    abiertosEstimados: toMoney(vEstimados),
    total: toMoney(vSellados.plus(vAbiertos).plus(vEstimados)),
    rollosSinPesar,
    sinPrecio,
  };
}
