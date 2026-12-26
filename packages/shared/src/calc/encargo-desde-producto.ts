import Decimal from 'decimal.js';
import type { StoreCustomField, StorePriceTier } from '../schemas/store';
import { campoAplica, tieneCampos } from './campos-personalizacion';
import type { OrderLine } from './order';
import { precioConTramos, tramoAplicable } from './store-pricing';

/**
 * Las reglas puras de un encargo armado desde productos de la tienda (2026-11-28).
 * Spec: docs/superpowers/specs/2026-11-28-encargos-desde-productos-design.md §6.2, §6.2.1, §6.3.
 *
 * El precio de un producto NO se reimplementa acá: se delega en `precioConTramos`, la
 * misma que usa la tienda, para que el encargo y la vitrina digan siempre lo mismo.
 */

/** La parte de una ficha de tienda que el encargo necesita. */
export interface ProductoParaEncargo {
  id: string;
  name: string;
  priceUsd: number;
  minQty: number;
  leadTimeDays: number | null;
  priceTiers: StorePriceTier[];
  custom: boolean;
  customRequired: boolean;
  /** Campos que reemplazan al cuadro único; ausente = ninguno. */
  customFields?: StoreCustomField[];
  optionGroups: {
    name: string;
    required: boolean;
    options: { value: string; priceDeltaUsd: number; leadTimeDays: number | null }[];
  }[];
}

export interface PrecioDeLineaDeEncargo {
  /** Lo que da la ficha de hoy; `null` si la línea no es de producto o el producto ya no existe. */
  sugerido: number | null;
  /** Precio sin tramo (base + recargos); `null` en los mismos casos que `sugerido`. */
  precioLista: number | null;
  /** Suma de las cantidades de TODAS las líneas de ese producto (0 si no es de producto). */
  cantidadDelProducto: number;
  /** `minQty` del tramo aplicado, o `null` si ninguno. */
  tramoDesde: number | null;
}

export interface CambioDeFicha {
  indice: number;
  descripcion: string;
  antes: number;
  despues: number;
}

const SEPARADOR = ' · ';

const redondear = (n: number): number => new Decimal(n).toDecimalPlaces(4).toNumber();

/**
 * El texto que se lee de una línea: nombre, valores de las opciones (en el orden del
 * arreglo) y la nota entre comillas. Sin opciones ni nota, la descripción tal cual.
 * Es la ÚNICA que arma este texto: detalle, nota de entrega, cotización y WhatsApp.
 */
export function descripcionDeLinea(l: OrderLine): string {
  return renglonesDeLinea(l).join(SEPARADOR);
}

/**
 * Lo mismo, con cada campo de personalización en SU renglón («Inicial izquierda: Y»). Es lo
 * que usan el detalle, los PDF y el WhatsApp; el reporte usa la de un solo renglón.
 */
export function renglonesDeLinea(l: OrderLine): string[] {
  const partes = [l.description, ...(l.options ?? []).map((o) => o.valor)];
  const nota = l.customNote?.trim();
  if (nota) partes.push(`"${nota}"`);
  return [partes.join(SEPARADOR), ...(l.customFields ?? []).map((c) => `${c.campo}: ${c.valor}`)];
}

function recargosDe(l: OrderLine, p: ProductoParaEncargo): number {
  let total = new Decimal(0);
  for (const o of l.options ?? []) {
    const opcion = p.optionGroups
      .find((g) => g.name === o.grupo)
      ?.options.find((x) => x.value === o.valor);
    if (opcion) total = total.plus(opcion.priceDeltaUsd);
  }
  return total.toNumber();
}

function cantidadesPorProducto(lineas: OrderLine[]): Map<string, Decimal> {
  const cantidades = new Map<string, Decimal>();
  for (const l of lineas) {
    if (!l.productId) continue;
    cantidades.set(l.productId, (cantidades.get(l.productId) ?? new Decimal(0)).plus(l.quantity));
  }
  return cantidades;
}

function precioDeFicha(
  l: OrderLine,
  p: ProductoParaEncargo,
  cantidad: number,
): { sugerido: number; precioLista: number; tramoDesde: number | null } {
  const recargos = recargosDe(l, p);
  const base = new Decimal(p.priceUsd).plus(recargos).toNumber();
  const aplicable = tramoAplicable(cantidad, p.priceTiers);
  return {
    sugerido: precioConTramos(base, cantidad, p.priceTiers, recargos),
    precioLista: redondear(base),
    tramoDesde: aplicable?.minQty ?? null,
  };
}

/**
 * Precio sugerido de cada línea, en el mismo orden que `lineas`. La cantidad del tramo es
 * la suma de TODAS las líneas del mismo producto (también las ESPECIAL).
 */
export function preciosDeEncargo(
  lineas: OrderLine[],
  productos: ProductoParaEncargo[],
): PrecioDeLineaDeEncargo[] {
  const cantidades = cantidadesPorProducto(lineas);
  return lineas.map((l) => {
    const producto = l.productId ? productos.find((p) => p.id === l.productId) : undefined;
    const cantidadDelProducto = l.productId ? (cantidades.get(l.productId)?.toNumber() ?? 0) : 0;
    if (!producto) {
      return { sugerido: null, precioLista: null, cantidadDelProducto, tramoDesde: null };
    }
    return { ...precioDeFicha(l, producto, cantidadDelProducto), cantidadDelProducto };
  });
}

/** Huella de una línea para comparar: cantidad + opciones en orden. El precio no cuenta. */
const huella = (l: OrderLine): string =>
  JSON.stringify([l.quantity, (l.options ?? []).map((o) => [o.grupo, o.valor])]);

function huellasPorProducto(lineas: OrderLine[]): Map<string, string[]> {
  const mapa = new Map<string, string[]>();
  for (const l of lineas) {
    if (!l.productId) continue;
    mapa.set(l.productId, [...(mapa.get(l.productId) ?? []), huella(l)]);
  }
  for (const v of mapa.values()) v.sort();
  return mapa;
}

/**
 * Ids de producto cuyas líneas cambiaron entre dos versiones del encargo: otra cantidad u
 * otras opciones, o una línea que aparece o desaparece. El orden de las líneas y las líneas
 * sueltas (sin producto) nunca cuentan.
 */
export function productosTocados(antes: OrderLine[], ahora: OrderLine[]): Set<string> {
  const a = huellasPorProducto(antes);
  const b = huellasPorProducto(ahora);
  const tocados = new Set<string>();
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    if (JSON.stringify(a.get(id) ?? []) !== JSON.stringify(b.get(id) ?? [])) tocados.add(id);
  }
  return tocados;
}

/**
 * Pone el precio sugerido en las líneas SUGERIDO cuyo producto está en `recalcular` y cuya
 * ficha existe. Nada más se toca: las ESPECIAL y las sueltas conservan su precio.
 * Las líneas SIN `priceMode` (encargos viejos) tampoco se recalculan nunca.
 */
export function aplicarPrecios(
  lineas: OrderLine[],
  productos: ProductoParaEncargo[],
  recalcular: Set<string> | 'todos',
): OrderLine[] {
  const precios = preciosDeEncargo(lineas, productos);
  return lineas.map((l, i) => {
    const sugerido = precios[i].sugerido;
    const toca =
      l.priceMode === 'SUGERIDO' &&
      l.productId &&
      sugerido !== null &&
      (recalcular === 'todos' || recalcular.has(l.productId));
    return toca ? { ...l, unitPrice: sugerido } : l;
  });
}

/**
 * Líneas SUGERIDO ya existentes cuyo precio cambió PORQUE LA FICHA CAMBIÓ (no por el tramo
 * de la cantidad nueva). Se aplica la ficha de HOY a la cantidad ORIGINAL del producto (la
 * suma en `antes`): si eso no da el precio que la línea tenía, la ficha cambió.
 *
 * `lineaAnterior[i]` es la línea `i` de `ahora` tal como estaba al abrir la edición (su
 * `unitPrice` y sus `options`); `undefined` si se agregó en esta edición, que no avisa.
 * La ficha de hoy se aplica con las opciones ORIGINALES: cambiar de tamaño es un cambio
 * legítimo de la línea, no un cambio de la ficha. Una línea que al abrir la edición NO era
 * `SUGERIDO` (ESPECIAL o vieja) nunca avisa.
 */
export function cambiosDeFicha(
  antes: OrderLine[],
  ahora: OrderLine[],
  lineaAnterior: (OrderLine | undefined)[],
  productos: ProductoParaEncargo[],
): CambioDeFicha[] {
  const cantidadesOriginales = cantidadesPorProducto(antes);
  const cambios: CambioDeFicha[] = [];
  ahora.forEach((l, indice) => {
    const anterior = lineaAnterior[indice];
    if (l.priceMode !== 'SUGERIDO' || !l.productId || !anterior) return;
    // Solo una línea que YA cobraba el sugerido al abrir la edición puede decir que la ficha
    // cambió: si era ESPECIAL (o vieja, sin priceMode) su precio no salía de la ficha, y
    // pasarla a «Usar el sugerido» es una decisión del dueño, no un cambio de la ficha.
    if (anterior.priceMode !== 'SUGERIDO') return;
    const previo = anterior.unitPrice;
    if (redondear(l.unitPrice) === redondear(previo)) return;
    const producto = productos.find((p) => p.id === l.productId);
    const cantidadOriginal = cantidadesOriginales.get(l.productId)?.toNumber() ?? 0;
    if (!producto || cantidadOriginal <= 0) return;
    const hoyALaCantidadVieja = precioDeFicha(anterior, producto, cantidadOriginal).sugerido;
    if (redondear(hoyALaCantidadVieja) === redondear(previo)) return;
    cambios.push({
      indice,
      descripcion: descripcionDeLinea(l),
      antes: previo,
      despues: l.unitPrice,
    });
  });
  return cambios;
}

/** El mayor plazo entre el del producto y el de las opciones elegidas; `null` si ninguno dice. */
export function diasDeProduccion(l: OrderLine, p: ProductoParaEncargo): number | null {
  const plazos: number[] = [];
  if (p.leadTimeDays !== null) plazos.push(p.leadTimeDays);
  for (const o of l.options ?? []) {
    const dias = p.optionGroups
      .find((g) => g.name === o.grupo)
      ?.options.find((x) => x.value === o.valor)?.leadTimeDays;
    if (dias !== null && dias !== undefined) plazos.push(dias);
  }
  return plazos.length ? Math.max(...plazos) : null;
}

/**
 * Costo congelado del encargo: Σ cantidad × costo unitario de las líneas que lo tienen.
 * Las de producto SIN costo se cuentan aparte (no valen 0: no se sabe). Una línea suelta
 * no tiene ficha que costear y no cuenta como "sin costo".
 */
export function costoDelEncargo(lineas: OrderLine[]): {
  costo: number;
  lineasConCosto: number;
  lineasSinCosto: number;
} {
  let costo = new Decimal(0);
  let lineasConCosto = 0;
  let lineasSinCosto = 0;
  for (const l of lineas) {
    if (typeof l.unitCost === 'number') {
      costo = costo.plus(new Decimal(l.quantity).times(l.unitCost));
      lineasConCosto += 1;
    } else if (l.productId) {
      lineasSinCosto += 1;
    }
  }
  return { costo: costo.toDecimalPlaces(4).toNumber(), lineasConCosto, lineasSinCosto };
}

/**
 * ¿Esta ficha exige la personalización? ÚNICA definición: la usan la API pública, el
 * registro de pedidos y el panel. La casilla sola no alcanza: en una ficha que dejó de ser
 * `custom` el servidor rechaza la nota, así que exigirla la volvería imposible de pedir. Con
 * campos tampoco cuenta: el cuadro no existe y cada campo dice si es obligatorio.
 */
export function exigePersonalizacion(p: {
  custom: boolean;
  customRequired?: boolean;
  customFields?: unknown;
}): boolean {
  return p.custom && p.customRequired === true && !tieneCampos(p);
}

/** La línea no trae la personalización que su ficha exige (vacía o solo espacios). */
export function faltaPersonalizacion(l: Pick<OrderLine, 'customNote'>, p: ProductoParaEncargo): boolean {
  return exigePersonalizacion(p) && !l.customNote?.trim();
}

/** Nombres de los campos obligatorios que la línea todavía no trae, según sus opciones. */
export function camposQueFaltan(
  l: Pick<OrderLine, 'options' | 'customFields'>,
  p: ProductoParaEncargo,
): string[] {
  if (!p.custom) return [];
  const elegidas = Object.fromEntries((l.options ?? []).map((o) => [o.grupo, o.valor]));
  return (p.customFields ?? [])
    .filter((c) => c.required && campoAplica(c, elegidas))
    .filter((c) => !(l.customFields ?? []).some((d) => d.campo === c.label && d.valor.trim()))
    .map((c) => c.label);
}
