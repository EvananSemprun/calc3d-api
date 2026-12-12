import { isDeepStrictEqual } from 'node:util';
import { precioConTramos, puede, type Rol, type StorePriceTier, type StoreProductUpdateDto } from '@calc3d/shared';
import { negar } from './permisos.guard';

/** Los montos llegan como `Decimal` de Prisma; el JSON, sin tipo. */
type Monto = number | string | { toString(): string };

export interface ProductoParaPrecio {
  priceUsd: Monto;
  compareAtUsd: Monto | null;
  minQty: number;
  priceTiers: unknown;
  input: unknown;
  optionGroups: { options: { id: string; priceDeltaUsd: Monto }[] }[];
}

const num = (v: Monto | null | undefined) => (v == null ? null : Number(v));

/**
 * Cada tramo, por lo que COBRA. El panel traduce un tramo viejo por porcentaje a
 * su precio al abrir la ficha: comparando la forma, guardar cualquier texto de
 * esa ficha parecería un cambio de precio.
 */
const preciosPorTramo = (tiers: StorePriceTier[], lista: number) =>
  tiers
    .map((t) => [t.minQty, precioConTramos(lista, t.minQty, [t], 0)])
    .sort((a, b) => a[0] - b[0]);

/** Solo las opciones con recargo, por id. Una nueva (sin id conocido) siempre es distinta. */
function recargosCambiados(
  actual: ProductoParaPrecio,
  grupos: NonNullable<StoreProductUpdateDto['optionGroups']>,
): boolean {
  const guardados = new Map(
    actual.optionGroups.flatMap((g) => g.options).map((o) => [o.id, Number(o.priceDeltaUsd)]),
  );
  for (const o of grupos.flatMap((g) => g.options)) {
    if ((o.priceDeltaUsd ?? 0) !== ((o.id && guardados.get(o.id)) || 0)) return true;
    if (o.id) guardados.delete(o.id);
  }
  // Lo que queda se va a borrar.
  return [...guardados.values()].some((recargo) => recargo !== 0);
}

/**
 * Qué campos de precio CAMBIAN DE VALOR. ⚠️ Por valor y no por presencia: el
 * panel reenvía la ficha entera al corregir una coma.
 */
export function camposDePrecioCambiados(
  actual: ProductoParaPrecio,
  dto: StoreProductUpdateDto,
): string[] {
  const lista = Number(actual.priceUsd);
  const cambios: string[] = [];
  if (dto.priceUsd !== undefined && dto.priceUsd !== lista) cambios.push('priceUsd');
  if (dto.compareAtUsd !== undefined && dto.compareAtUsd !== num(actual.compareAtUsd)) {
    cambios.push('compareAtUsd');
  }
  if (dto.minQty !== undefined && dto.minQty !== actual.minQty) cambios.push('minQty');
  if (
    dto.priceTiers !== undefined &&
    !isDeepStrictEqual(
      preciosPorTramo(dto.priceTiers, dto.priceUsd ?? lista),
      preciosPorTramo((actual.priceTiers as StorePriceTier[] | null) ?? [], lista),
    )
  ) {
    cambios.push('priceTiers');
  }
  // `isDeepStrictEqual` no mira el orden de las claves, que JSONB no conserva.
  if (dto.input !== undefined && !isDeepStrictEqual(dto.input ?? null, actual.input ?? null)) {
    cambios.push('input');
  }
  if (dto.optionGroups !== undefined && recargosCambiados(actual, dto.optionGroups)) {
    cambios.push('optionGroups');
  }
  return cambios;
}

/** Lo que `PermisosGuard` no ve: publicar, ocultar y el precio de un publicado. */
export function exigirReglasDeProducto(
  rol: Rol,
  actual: { visible: boolean } & ProductoParaPrecio,
  dto: StoreProductUpdateDto,
): void {
  if (
    dto.visible !== undefined &&
    dto.visible !== actual.visible &&
    !puede(rol, 'store.product.publish')
  ) {
    throw negar(rol, 'store.product.publish');
  }
  if (
    actual.visible &&
    !puede(rol, 'store.product.pricePublished') &&
    camposDePrecioCambiados(actual, dto).length > 0
  ) {
    throw negar(rol, 'store.product.pricePublished');
  }
}
