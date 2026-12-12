import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Rol } from '@calc3d/shared';

/**
 * Quién hace el request, resuelto por `AutenticacionGuard`: una persona (JWT) o
 * un token de API de solo lectura.
 */
export interface AuthUser {
  /** Con un token de API es `token:<id>`: no hay una persona detrás. */
  userId: string;
  email: string;
  name: string;
  organizationId: string;
  role: Rol;
  actorType: 'USER' | 'API_TOKEN';
}

/** Inyecta el AuthUser del request en un parámetro del controlador. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUser => {
    const request = ctx.switchToHttp().getRequest();
    return request.user as AuthUser;
  },
);
