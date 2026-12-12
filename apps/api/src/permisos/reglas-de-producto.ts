import { BadRequestException } from '@nestjs/common';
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
  optionGroups: { id: string; required: boolean; options: { id: string; priceDeltaUsd: Monto }[] }[];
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

/**
 * Lo que las opciones SUMAN al precio: cada recargo, en qué grupo está (dos grupos
 * se suman, dos opciones del mismo grupo no) y si elegir es obligatorio. Las
 * opciones sin recargo no aparecen: agregarlas o quitarlas es editar la ficha.
 */
const recargos = (
  grupos: {
    id?: string;
    required?: boolean;
    options: { id?: string; priceDeltaUsd?: Monto }[];
  }[],
) =>
  grupos
    .flatMap((g) => {
      const montos = g.options.map((o) => Number(o.priceDeltaUsd ?? 0));
      const conRecargo = g.options
        .map((o, i) => `${g.id}|${g.required === true}|${o.id}|${montos[i]}`)
        .filter((_, i) => montos[i] !== 0);
      // En un grupo obligatorio, el recargo más chico se paga siempre.
      const piso = g.required ? Math.min(...montos) : 0;
      return piso ? [...conRecargo, `${g.id}|piso|${piso}`] : conRecargo;
    })
    .sort();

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
  if (dto.optionGroups !== undefined && !isDeepStrictEqual(recargos(dto.optionGroups), recargos(actual.optionGroups))) {
    cambios.push('optionGroups');
  }
  return cambios;
}

/**
 * Cada grupo y cada opción, una sola vez. ⚠️ Es una guarda de PRECIO: al guardar se
 * aplican en orden y gana la última, así que repetir una opción con recargo 0 lo
 * anulaba sin que `recargos` lo viera.
 */
function exigirIdsUnicos(grupos: NonNullable<StoreProductUpdateDto['optionGroups']>): void {
  const ids = grupos.flatMap((g) => [g.id, ...g.options.map((o) => o.id)]).filter(Boolean);
  if (new Set(ids).size !== ids.length) {
    throw new BadRequestException('Hay un grupo o una opción repetida. Recarga la ficha y vuelve a guardar.');
  }
}

/** Lo que `PermisosGuard` no ve: publicar, ocultar y el precio de un publicado. */
export function exigirReglasDeProducto(
  rol: Rol,
  actual: { visible: boolean } & ProductoParaPrecio,
  dto: StoreProductUpdateDto,
): void {
  if (dto.optionGroups) exigirIdsUnicos(dto.optionGroups);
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
