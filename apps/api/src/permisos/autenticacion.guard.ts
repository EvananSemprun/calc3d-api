import { ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { PUBLICA_KEY } from './decoradores';

/**
 * QUIÉN ERES. Guard GLOBAL: toda ruta exige sesión salvo las `@Publica()`.
 *
 * ⚠️ Tiene que ser global y registrarse ANTES que `PermisosGuard`: en Nest los
 * guards globales corren antes que los de controller, así que con la sesión
 * resuelta en cada controller el de permisos nunca vería `req.user`.
 */
@Injectable()
export class AutenticacionGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector: Reflector) {
    super();
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const publica = this.reflector.getAllAndOverride<boolean>(PUBLICA_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (publica) return true;
    return (await super.canActivate(ctx)) as boolean;
  }
}
