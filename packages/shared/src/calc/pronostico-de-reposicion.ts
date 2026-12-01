import { restockKey, previousMonth } from './stock';

/**
 * REPOSICIÓN SEGÚN EL CONSUMO (fase 3 del conteo rápido, 2026-12-01).
 *
 * La lista «Hay que reponer» sabía QUÉ color falta, pero no CUÁNTO se gasta: el pedido
 * proponía un rollo fijo por color. Esto deriva, por tipo + color (la MISMA clave de la
 * lista, `restockKey`), cuántos rollos se gastan por mes, cuántos quedan y para cuántos
 * días alcanzan.
 *
 * ⚠️ **Es un PRONÓSTICO, no plata.** Ningún número de dinero sale de acá: por eso un
 * cierre viejo sin estimado se completa con la fracción de HOY de Configuración (en la
 * valuación eso estaría prohibido: movería un mes cerrado).
 *
 * ⚠️ **Tiende a SUBESTIMAR, y se sabe.** Un rollo que sigue «en uso» entre dos cierres
 * sin pesarse aporta consumo 0 aunque se haya gastado (su estimado es el mismo). Por eso
 * la pantalla dice «~» y el pedido redondea hacia arriba. Pesar mejora el pronóstico.
 */

/** Un conteo de ficha, con lo que hace falta para pasarlo a rollos. */
export interface CasillaParaPronostico {
  materialId: string;
  sealed: number;
  inUse: number;
  running: number;
  inUseGramos?: number | null;
  runningGramos?: number | null;
  inUseGramosEstimados?: number | null;
  runningGramosEstimados?: number | null;
}

export interface FichaParaPronostico {
  id: string;
  type: string | null;
  color: string | null;
  rollGrams: number;
}

/** Las fracciones de Configuración (`filamentoEstimadoEnUso` / `...PorAcabarse`). */
export interface FraccionesEstimadas {
  enUso: number;
  porAcabarse: number;
}

/** Un mes CERRADO con sus conteos. */
export interface CierreParaPronostico {
  month: string;
  counts: CasillaParaPronostico[];
}

export interface PronosticoDeColor {
  /** rollos-equivalentes gastados por mes, en promedio */
  porMes: number;
  /** cuántos meses entraron en el promedio (1 a 3) */
  meses: number;
  /** rollos-equivalentes que quedan al cierre del mes */
  quedan: number;
  /** días que alcanza lo que queda; null si no hay consumo */
  dias: number | null;
}

/** Cuántos consumos mensuales entran en el promedio. */
export const MESES_DEL_PRONOSTICO = 3;

const DIAS_DEL_MES = 30;

/**
 * Una casilla abierta en rollos. Admite pesar UN rollo (como el cierre): el resto son
 * «sin pesar» y valen sus gramos estimados congelados o, en un cierre viejo, la fracción.
 */
function casillaEnRollos(
  rollos: number,
  gramos: number | null | undefined,
  estimados: number | null | undefined,
  rollGrams: number,
  fraccion: number,
): number {
  if (rollos <= 0) return 0;
  const hayGramos = rollGrams > 0;
  const pesado = gramos != null ? 1 : 0;
  const pesadoEnRollos = pesado ? (hayGramos ? (gramos as number) / rollGrams : fraccion) : 0;
  const sinPesar = rollos - pesado;
  const sinPesarEnRollos =
    sinPesar <= 0
      ? 0
      : estimados != null && hayGramos
        ? estimados / rollGrams
        : sinPesar * fraccion;
  return pesadoEnRollos + sinPesarEnRollos;
}

/** Lo que queda de una ficha en rollos-equivalentes. */
export function rollosEquivalentes(
  c: CasillaParaPronostico,
  rollGrams: number,
  fr: FraccionesEstimadas,
): number {
  return (
    c.sealed +
    casillaEnRollos(c.inUse, c.inUseGramos, c.inUseGramosEstimados, rollGrams, fr.enUso) +
    casillaEnRollos(c.running, c.runningGramos, c.runningGramosEstimados, rollGrams, fr.porAcabarse)
  );
}

/**
 * El pronóstico por color al cierre de `mes`.
 *
 * - `cierres` son los meses CERRADOS (en cualquier orden); un mes sin conteo de una ficha
 *   es 0 para esa ficha, igual que en la lista.
 * - `compras[mes][materialId]` = rollos que entraron ese mes.
 * - Un consumo solo existe si el mes Y el anterior están cerrados. Se toman los últimos
 *   `MESES_DEL_PRONOSTICO` hasta `mes` (nunca posteriores). Un consumo negativo (conteo
 *   raro) cuenta como 0: saltarlo inflaría el promedio.
 * - Cada color cuenta solo desde el primer mes en que APARECE (un conteo o una compra):
 *   antes no existía, y promediarlo con esos ceros lo subestimaba. `meses` es por color.
 * - Un color sin ningún consumo propio no tiene entrada; con `mes` sin cerrar, el mapa
 *   viene vacío.
 */
export function pronosticoPorColor(
  fichas: FichaParaPronostico[],
  cierres: CierreParaPronostico[],
  compras: Record<string, Record<string, number | undefined> | undefined>,
  fr: FraccionesEstimadas,
  mes: string,
): Map<string, PronosticoDeColor> {
  const porMes = new Map(cierres.filter((c) => c.month <= mes).map((c) => [c.month, c]));
  const resultado = new Map<string, PronosticoDeColor>();
  const actual = porMes.get(mes);
  if (!actual) return resultado;

  const fichaPorId = new Map(fichas.map((f) => [f.id, f]));
  const claves = [...new Set(fichas.map((f) => restockKey(f)))];

  /** Rollos-equivalentes por color de un cierre. */
  const porColor = (cierre: CierreParaPronostico): Map<string, number> => {
    const m = new Map<string, number>();
    for (const c of cierre.counts) {
      const f = fichaPorId.get(c.materialId);
      if (!f) continue;
      const k = restockKey(f);
      m.set(k, (m.get(k) ?? 0) + rollosEquivalentes(c, f.rollGrams, fr));
    }
    return m;
  };
  const comprasPorColor = (month: string): Map<string, number> => {
    const m = new Map<string, number>();
    for (const [id, rollos] of Object.entries(compras[month] ?? {})) {
      const f = fichaPorId.get(id);
      if (!f || !rollos) continue;
      const k = restockKey(f);
      m.set(k, (m.get(k) ?? 0) + rollos);
    }
    return m;
  };

  // El primer mes en que cada color APARECE (un conteo o una compra). ⚠️ Antes de eso el
  // color no existía: promediarlo con esos meses en 0 lo subestimaba (revisión final,
  // 2026-12-01: 3 rollos gastados en su primer mes daban «~1 rollo/mes»).
  const primerMes = new Map<string, string>();
  const anotar = (k: string, m: string) => {
    const previo = primerMes.get(k);
    if (!previo || m < previo) primerMes.set(k, m);
  };
  for (const [m, cierre] of porMes) {
    for (const c of cierre.counts) {
      const f = fichaPorId.get(c.materialId);
      if (f) anotar(restockKey(f), m);
    }
  }
  for (const [m, delMes] of Object.entries(compras)) {
    if (m > mes) continue;
    for (const [id, rollos] of Object.entries(delMes ?? {})) {
      const f = fichaPorId.get(id);
      if (f && rollos) anotar(restockKey(f), m);
    }
  }

  // Los meses con par (el anterior también cerrado), del más nuevo al más viejo.
  const conPar = [...porMes.keys()]
    .filter((m) => porMes.has(previousMonth(m)))
    .sort()
    .reverse();
  if (conPar.length === 0) return resultado;

  const consumos = conPar.map((m) => {
    const ahora = porColor(porMes.get(m) as CierreParaPronostico);
    const antes = porColor(porMes.get(previousMonth(m)) as CierreParaPronostico);
    const entraron = comprasPorColor(m);
    return {
      mes: m,
      de: (k: string) =>
        Math.max(0, (antes.get(k) ?? 0) + (entraron.get(k) ?? 0) - (ahora.get(k) ?? 0)),
    };
  });
  const quedanPorColor = porColor(actual);

  for (const k of claves) {
    const desde = primerMes.get(k);
    if (!desde) continue;
    const suyos = consumos.filter((c) => c.mes >= desde).slice(0, MESES_DEL_PRONOSTICO);
    if (suyos.length === 0) continue;
    const promedio = suyos.reduce((s, c) => s + c.de(k), 0) / suyos.length;
    const quedan = quedanPorColor.get(k) ?? 0;
    resultado.set(k, {
      porMes: redondear(promedio),
      meses: suyos.length,
      quedan: redondear(quedan),
      dias: promedio > 0 ? Math.floor((quedan / promedio) * DIAS_DEL_MES) : null,
    });
  }
  return resultado;
}

/** A dos decimales: los rollos-equivalentes son un pronóstico, no plata. */
const redondear = (x: number) => Math.round(x * 100) / 100;
