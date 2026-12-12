import { ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { ApiTokensService, PREFIJO_TOKEN } from '../api-tokens/api-tokens.service';
import type { AuthUser } from '../common/auth-user';
import { PUBLICA_KEY } from './decoradores';

/**
 * QUIÉN ERES. Guard GLOBAL: toda ruta exige sesión (JWT) o un token de API,
 * salvo las `@Publica()`.
 *
 * ⚠️ Tiene que ser global y registrarse ANTES que `PermisosGuard`: en Nest los
 * guards globales corren antes que los de controller, así que con la sesión
 * resuelta en cada controller el de permisos nunca vería `req.user`.
 */
@Injectable()
export class AutenticacionGuard extends AuthGuard('jwt') {
  constructor(
    private readonly reflector: Reflector,
    private readonly apiTokens: ApiTokensService,
  ) {
    super();
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const publica = this.reflector.getAllAndOverride<boolean>(PUBLICA_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (publica) return true;

    const req = ctx
      .switchToHttp()
      .getRequest<{ headers: { authorization?: string }; user?: AuthUser }>();
    const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '')?.[1];
    if (bearer?.startsWith(PREFIJO_TOKEN)) {
      const actor = await this.apiTokens.resolver(bearer);
      if (!actor) throw new UnauthorizedException('Token inválido o revocado');
      req.user = actor;
      return true;
    }
    return (await super.canActivate(ctx)) as boolean;
  }
}
