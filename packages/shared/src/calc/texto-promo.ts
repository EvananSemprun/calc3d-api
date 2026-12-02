import type { StorePriceTier } from '../schemas/store';
import { precioConTramos } from './store-pricing';

/** Una opción de la ficha, con lo que el texto de promoción necesita de ella. */
export interface OpcionParaPromo {
  value: string;
  /** Recargo sobre el precio de lista (0 = no lo cambia; puede ser negativo). */
  priceDeltaUsd: number;
  /** Días de producción propios de la opción; null/ausente = los de la ficha. */
  leadTimeDays?: number | null;
}

/** Lo que hace falta de una ficha de la tienda para rellenar su texto de promoción. */
export interface ProductoParaPromo {
  name: string;
  slug: string;
  priceUsd: number;
  visible: boolean;
  priceTiers: StorePriceTier[];
  minQty?: number;
  /** Días de producción de la ficha. null, ausente o 0 = no hay dato. */
  leadTimeDays?: number | null;
  optionGroups?: { name: string; options: OpcionParaPromo[] }[];
}

/**
 * Los datos que se rellenan solos al copiar, escritos entre llaves en el texto.
 * El orden es el del menú «Insertar» del panel.
 */
export const DATOS_DE_PROMO = ['nombre', 'precio', 'tramos', 'opciones', 'dias', 'enlace'] as const;

type DatoDePromo = (typeof DATOS_DE_PROMO)[number];

const MARCADOR = /\{([^{}]*)\}/g;

const esDato = (nombre: string): nombre is DatoDePromo =>
  (DATOS_DE_PROMO as readonly string[]).includes(nombre);

/**
 * `$2,50` · `$6`: coma decimal, dos decimales, y SIN decimales si el precio es
 * entero. Se redondea a centavos ANTES de decidir, así 5,999 es «$6» y no «$6,00».
 */
const aDolares = (n: number): string => {
  const centavos = Math.round(n * 100);
  return centavos % 100 === 0 ? `$${centavos / 100}` : `$${(centavos / 100).toFixed(2).replace('.', ',')}`;
};

/** «a», «a y b», «a, b y c» (con `nexo` «o»: «a, b o c»). */
function enumerar(partes: string[], nexo: 'y' | 'o'): string {
  if (partes.length <= 1) return partes.join('');
  return `${partes.slice(0, -1).join(', ')} ${nexo} ${partes[partes.length - 1]}`;
}

const enDias = (n: number): string => (n === 1 ? '1 día' : `${n} días`);

/** Los grupos con al menos una opción con nombre; una opción a medio escribir no cuenta. */
function gruposConOpciones(p: ProductoParaPromo) {
  return (p.optionGroups ?? [])
    .map((g) => ({ name: g.name.trim(), options: g.options.filter((o) => o.value.trim() !== '') }))
    .filter((g) => g.options.length > 0);
}

/** Un tramo por línea: `• Desde 10 u: $1,25 c/u`. */
function textoDeTramos(p: ProductoParaPromo): string {
  return [...p.priceTiers]
    .sort((a, b) => a.minQty - b.minQty)
    // recargos 0: el texto muestra el precio de lista del tramo, sin opciones.
    .map((t) => `• Desde ${t.minQty} u: ${aDolares(precioConTramos(p.priceUsd, t.minQty, [t], 0))} c/u`)
    .join('\n');
}

/** Los días de la ficha, o null si no hay dato (0 es el campo vacío, no «listo hoy»). */
const diasDeLaFicha = (p: ProductoParaPromo): number | null =>
  p.leadTimeDays != null && p.leadTimeDays > 0 ? p.leadTimeDays : null;

/** Las opciones cuyos días difieren de los de la ficha, agrupadas por días. */
function diasPorOpcion(p: ProductoParaPromo): Map<number, string[]> {
  const base = diasDeLaFicha(p);
  const porDias = new Map<number, string[]>();
  for (const grupo of gruposConOpciones(p)) {
    for (const o of grupo.options) {
      const dias = o.leadTimeDays;
      if (dias == null || dias <= 0 || dias === base) continue;
      porDias.set(dias, [...(porDias.get(dias) ?? []), o.value.trim()]);
    }
  }
  return porDias;
}

/** `Listo en 2 días (25 cm y 30 cm: 3 días)` · `Entrega a convenir`. */
function textoDeDias(p: ProductoParaPromo): string {
  const base = diasDeLaFicha(p);
  const principal = base === null ? 'Entrega a convenir' : `Listo en ${enDias(base)}`;
  const excepciones = [...diasPorOpcion(p).entries()]
    .sort(([a], [b]) => a - b)
    .map(([dias, valores]) => `${enumerar(valores, 'y')}: ${enDias(dias)}`);
  return excepciones.length ? `${principal} (${excepciones.join('; ')})` : principal;
}

/**
 * Los grupos de opciones. El que CAMBIA el precio va en lista con el precio final
 * de cada opción (lista + su recargo); el que no, en una línea.
 *
 * Con dos grupos que cambian el precio, cada lista suma solo SU recargo: no se
 * combinan (serían N×M renglones y el cliente pregunta igual).
 */
function textoDeOpciones(p: ProductoParaPromo): string {
  return gruposConOpciones(p)
    .map((g) => {
      const cambiaElPrecio = g.options.some((o) => o.priceDeltaUsd !== 0);
      if (!cambiaElPrecio) return `${g.name}: ${enumerar(g.options.map((o) => o.value.trim()), 'o')}`;
      const renglones = g.options.map((o) => `• ${o.value.trim()}: ${aDolares(p.priceUsd + o.priceDeltaUsd)}`);
      return [`${g.name}:`, ...renglones].join('\n');
    })
    .join('\n');
}

function valorDe(dato: DatoDePromo, p: ProductoParaPromo, urlTienda: string): string {
  switch (dato) {
    case 'nombre':
      return p.name;
    case 'precio':
      return aDolares(p.priceUsd);
    case 'tramos':
      return textoDeTramos(p);
    case 'opciones':
      return textoDeOpciones(p);
    case 'dias':
      return textoDeDias(p);
    case 'enlace':
      return `${urlTienda.replace(/\/+$/, '')}/producto/${p.slug}`;
  }
}

/**
 * Rellena los datos entre llaves del texto de promoción (`DATOS_DE_PROMO`) con los
 * de la ficha. Un dato desconocido (`{precios}`) se deja tal cual:
 * `avisosDeTextoPromo` lo reporta.
 */
export function rellenarTextoPromo(texto: string, p: ProductoParaPromo, urlTienda: string): string {
  return texto.replace(MARCADOR, (entero, nombre: string) =>
    esDato(nombre) ? valorDe(nombre, p, urlTienda) : entero,
  );
}

/** Avisos (no bloquean) sobre un texto de promoción, en español y sin repetirse. */
export function avisosDeTextoPromo(texto: string, p: ProductoParaPromo): string[] {
  const usados = new Set([...texto.matchAll(MARCADOR)].map((m) => m[1]));
  const avisos: string[] = [];
  for (const nombre of usados) {
    if (!esDato(nombre)) {
      avisos.push(
        `{${nombre}} no es un dato conocido y saldrá tal cual. Los datos son: ${DATOS_DE_PROMO.map((d) => `{${d}}`).join(', ')}.`,
      );
    }
  }
  if (usados.has('enlace') && !p.visible) {
    avisos.push('{enlace} apunta a una ficha en borrador: el enlace no abrirá nada hasta que la publiques.');
  }
  if (usados.has('tramos') && p.priceTiers.length === 0) {
    avisos.push('{tramos} quedará vacío porque la ficha no tiene tramos de precio por cantidad.');
  }
  if (usados.has('opciones') && gruposConOpciones(p).length === 0) {
    avisos.push('{opciones} quedará vacío porque la ficha no tiene opciones.');
  }
  if (usados.has('dias') && diasDeLaFicha(p) === null && diasPorOpcion(p).size === 0) {
    avisos.push('{dias} dirá «Entrega a convenir» porque la ficha no tiene días de producción.');
  }
  return avisos;
}
