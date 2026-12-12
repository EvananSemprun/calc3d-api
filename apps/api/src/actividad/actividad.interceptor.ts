import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ACCIONES_SIN_REGISTRO, type Accion } from '@calc3d/shared';
import { concatMap, type Observable } from 'rxjs';
import type { AuthUser } from '../common/auth-user';
import { ENTIDAD_KEY, PERMISO_KEY, type TipoDeEntidad } from '../permisos/decoradores';
import { leeNomas } from '../permisos/permisos.guard';
import { ActividadService } from './actividad.service';

interface Pedido {
  method: string;
  originalUrl: string;
  params: Record<string, string>;
  user?: AuthUser;
}

/**
 * REGISTRO DE ACTIVIDAD: quién hizo qué, y sobre qué. Global, y lee el mismo
 * `@Permiso` que el guard: una ruta nueva queda registrada sin tocar nada.
 *
 * Solo lo que SALIÓ BIEN. El nombre y el rol se guardan como eran ese día.
 */
@Injectable()
export class ActividadInterceptor implements NestInterceptor {
  private readonly logger = new Logger('Actividad');

  constructor(
    private readonly reflector: Reflector,
    private readonly actividad: ActividadService,
  ) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest<Pedido>();
    const leer = <T>(clave: string) =>
      this.reflector.getAllAndOverride<T | undefined>(clave, [ctx.getHandler(), ctx.getClass()]);
    const accion = leer<Accion>(PERMISO_KEY);
    const { user } = req;
    if (
      !user ||
      user.actorType !== 'USER' ||
      !accion ||
      leeNomas(req.method) ||
      ACCIONES_SIN_REGISTRO.has(accion)
    ) {
      return next.handle();
    }

    const tipo = leer<TipoDeEntidad>(ENTIDAD_KEY) ?? null;
    return next.handle().pipe(
      concatMap(async (respuesta: unknown) => {
        await this.anotar(req, user, accion, tipo, respuesta);
        return respuesta;
      }),
    );
  }

  /** El cambio ya está hecho: que no se pueda anotar no puede volverlo un error. */
  private async anotar(
    req: Pedido,
    user: AuthUser,
    accion: Accion,
    tipo: TipoDeEntidad | null,
    respuesta: unknown,
  ) {
    const idCreado = (respuesta as { id?: unknown } | null | undefined)?.id;
    try {
      await this.actividad.registrar({
        organizationId: user.organizationId,
        userId: user.userId,
        actorName: user.name || user.email,
        actorRole: user.role,
        action: accion,
        method: req.method,
        path: req.originalUrl.split('?')[0],
        entityType: tipo,
        entityId: tipo && (req.params.id ?? (typeof idCreado === 'string' ? idCreado : null)),
      });
    } catch (e) {
      this.logger.error(`No se pudo registrar ${accion} de ${user.userId}: ${(e as Error).message}`);
    }
  }
}
