import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ETIQUETA_ACCION, NOMBRE_ROL, puede, type Accion, type Rol } from '@calc3d/shared';
import type { AuthUser } from '../common/auth-user';
import { PERMISO_KEY, PUBLICA_KEY, SIN_TOKEN_KEY, SOLO_DUENO_KEY } from './decoradores';

const VERBOS_QUE_LEEN = new Set(['GET', 'HEAD', 'OPTIONS']);

export const leeNomas = (verbo: string) => VERBOS_QUE_LEEN.has(verbo.toUpperCase());

/** El 403 de un rol que no alcanza. Uno solo, para que el guard y los servicios digan lo mismo. */
export function negar(rol: Rol, accion: Accion): ForbiddenException {
  return new ForbiddenException(
    `Tu rol (${NOMBRE_ROL[rol]}) no puede ${ETIQUETA_ACCION[accion].permiso}.`,
  );
}

/**
 * QUÉ PUEDES HACER. Guard GLOBAL, corre después de `AutenticacionGuard`.
 *
 * NIEGA POR DEFECTO: una ruta que escribe y no declara `@Permiso` responde 403
 * para todos. Lo que depende de los CAMPOS del cuerpo (cancelar un encargo, el
 * precio de un publicado) no se ve desde acá: está en `reglas-de-*.ts`.
 */
@Injectable()
export class PermisosGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const leer = <T>(clave: string) =>
      this.reflector.getAllAndOverride<T | undefined>(clave, [ctx.getHandler(), ctx.getClass()]);

    if (leer<boolean>(PUBLICA_KEY)) return true;

    const req = ctx.switchToHttp().getRequest<{ method: string; user?: AuthUser }>();
    const user = req.user;
    if (!user) throw new UnauthorizedException();

    const lee = leeNomas(req.method);
    const soloDueno = leer<boolean>(SOLO_DUENO_KEY);

    if (user.actorType === 'API_TOKEN') {
      if (!lee) throw new ForbiddenException('Un token de solo lectura no puede escribir.');
      if (soloDueno || leer<boolean>(SIN_TOKEN_KEY)) {
        throw new ForbiddenException('Esta ruta no se puede leer con un token.');
      }
    }
    if (soloDueno && user.role !== 'OWNER') {
      throw new ForbiddenException('Esta sección es solo del Dueño.');
    }
    if (lee) return true;

    const accion = leer<Accion>(PERMISO_KEY);
    if (!accion) throw new ForbiddenException('Esta acción no tiene permiso declarado.');
    if (!puede(user.role, accion)) throw negar(user.role, accion);
    return true;
  }
}
