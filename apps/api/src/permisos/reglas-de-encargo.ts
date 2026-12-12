import { ForbiddenException } from '@nestjs/common';
import type { OrderStatus } from '@prisma/client';
import { puede, type Rol } from '@calc3d/shared';
import { negar } from './permisos.guard';

/**
 * Lo que `PermisosGuard` no ve: depende del estado GUARDADO del encargo y de lo
 * que trae el cuerpo. Se llama antes de escribir nada.
 */
const CERRADO: Record<OrderStatus, boolean> = {
  QUOTED: false,
  CONFIRMED: false,
  IN_PRODUCTION: false,
  READY: false,
  DELIVERED: true,
  CANCELLED: true,
};

/** `actual` es null al crear. */
export function exigirReglasDeEncargo(
  rol: Rol,
  actual: { status: OrderStatus } | null,
  dto: { status?: OrderStatus },
): void {
  if (actual && CERRADO[actual.status] && !puede(rol, 'orders.editClosed')) {
    throw new ForbiddenException('Un encargo entregado o cancelado solo lo edita el Dueño.');
  }
  if (dto.status === 'CANCELLED' && !puede(rol, 'orders.cancel')) throw negar(rol, 'orders.cancel');
}

/** Cobrar uno entregado es lo normal (se paga al recibir); uno cancelado, no. */
export function exigirAbonoPermitido(rol: Rol, actual: { status: OrderStatus }): void {
  if (actual.status === 'CANCELLED' && !puede(rol, 'orders.editClosed')) {
    throw new ForbiddenException('Un encargo cancelado solo lo cobra el Dueño.');
  }
}
