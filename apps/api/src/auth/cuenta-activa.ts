import { UnauthorizedException } from '@nestjs/common';
import type { MembershipStatus } from '@prisma/client';

export const CUENTA_DESACTIVADA = 'Tu cuenta está desactivada';

/** Exhaustivo: un estado nuevo no compila hasta decidir si deja entrar. */
const DEJA_ENTRAR: Record<MembershipStatus, boolean> = { ACTIVE: true, DISABLED: false };

export function cuentaActiva(m: { status: MembershipStatus }): boolean {
  return DEJA_ENTRAR[m.status] === true;
}

export function exigirCuentaActiva(m: { status: MembershipStatus }): void {
  if (!cuentaActiva(m)) throw new UnauthorizedException(CUENTA_DESACTIVADA);
}
