import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from '../prisma/prisma.service';
import type { Rol } from '@calc3d/shared';
import type { AuthUser } from '../common/auth-user';
import { resolveJwtSecret } from './jwt-secret';
import { exigirCuentaActiva } from './cuenta-activa';

interface JwtPayload {
  sub: string; // userId
  email: string;
  organizationId: string;
  role: Rol;
}

/** Cada cuánto se anota el último acceso (no en cada request). */
export const ENFRIAMIENTO_MS = 5 * 60_000;

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  private readonly logger = new Logger('JwtStrategy');

  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: resolveJwtSecret(config),
    });
  }

  async validate(payload: JwtPayload): Promise<AuthUser> {
    // Verifica que la membresía siga existiendo (multi-tenant) y lee los datos
    // actuales del usuario desde la DB (para reflejar cambios de perfil).
    const membership = await this.prisma.membership.findUnique({
      where: {
        userId_organizationId: {
          userId: payload.sub,
          organizationId: payload.organizationId,
        },
      },
      include: { user: { select: { email: true, name: true } } },
    });
    if (!membership) {
      throw new UnauthorizedException('Membresía inválida');
    }
    // ⚠️ Esto es lo que hace que desactivar sea INSTANTÁNEO: el access token
    // sigue firmado y vigente hasta 15 minutos.
    exigirCuentaActiva(membership);
    this.anotarAcceso(membership.id, membership.lastSeenAt);
    return {
      userId: payload.sub,
      email: membership.user.email,
      name: membership.user.name,
      organizationId: payload.organizationId,
      role: membership.role,
      actorType: 'USER',
    };
  }

  /** Sin esperar: que no se pueda anotar el acceso no puede tumbar el request. */
  private anotarAcceso(id: string, lastSeenAt: Date | null) {
    const ahora = new Date();
    if (lastSeenAt && ahora.getTime() - lastSeenAt.getTime() < ENFRIAMIENTO_MS) return;
    this.prisma.membership
      .update({ where: { id }, data: { lastSeenAt: ahora } })
      .catch((e: Error) => this.logger.warn(`No se pudo anotar el último acceso: ${e.message}`));
  }
}
