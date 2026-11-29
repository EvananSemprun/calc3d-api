import type { StorePriceTier } from '../schemas/store';
import { precioConTramos } from './store-pricing';

/** Lo que hace falta de una ficha de la tienda para rellenar su texto de promoción. */
export interface ProductoParaPromo {
  name: string;
  slug: string;
  priceUsd: number;
  visible: boolean;
  priceTiers: StorePriceTier[];
  minQty?: number;
}

/** Los datos que se rellenan solos al copiar, escritos entre llaves en el texto. */
export const DATOS_DE_PROMO = ['nombre', 'precio', 'tramos', 'enlace'] as const;

type DatoDePromo = (typeof DATOS_DE_PROMO)[number];

const MARCADOR = /\{([^{}]*)\}/g;

const esDato = (nombre: string): nombre is DatoDePromo =>
  (DATOS_DE_PROMO as readonly string[]).includes(nombre);

/** `$2,50`: coma decimal y 2 decimales. */
const aDolares = (n: number): string => `$${n.toFixed(2).replace('.', ',')}`;

function textoDeTramos(p: ProductoParaPromo): string {
  return [...p.priceTiers]
    .sort((a, b) => a.minQty - b.minQty)
    // recargos 0: el texto muestra el precio de lista del tramo, sin opciones.
    .map((t) => `${t.minQty} u: ${aDolares(precioConTramos(p.priceUsd, t.minQty, [t], 0))}`)
    .join(' · ');
}

function valorDe(dato: DatoDePromo, p: ProductoParaPromo, urlTienda: string): string {
  switch (dato) {
    case 'nombre':
      return p.name;
    case 'precio':
      return aDolares(p.priceUsd);
    case 'tramos':
      return textoDeTramos(p);
    case 'enlace':
      return `${urlTienda.replace(/\/+$/, '')}/producto/${p.slug}`;
  }
}

/**
 * Rellena los datos `{nombre}`, `{precio}`, `{tramos}` y `{enlace}` del texto de
 * promoción con los de la ficha. Un dato desconocido (`{precios}`) se deja tal cual:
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
  return avisos;
}
