import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { ApiToken } from '@prisma/client';
import type { ApiTokenCreated, ApiTokenView } from '@calc3d/shared';
import { createHash, randomBytes } from 'node:crypto';
import type { AuthUser } from '../common/auth-user';
import { PrismaService } from '../prisma/prisma.service';

/** Por el prefijo se distingue de un JWT sin intentar validarlo. */
export const PREFIJO_TOKEN = 'c3d_ro_';
const CARACTERES_VISIBLES = PREFIJO_TOKEN.length + 6;
const ENFRIAMIENTO_MS = 5 * 60_000;

const sha256 = (token: string) => createHash('sha256').update(token).digest('hex');

/** Campo por campo: el `tokenHash` no sale nunca. */
const vista = (t: ApiToken): ApiTokenView => ({
  id: t.id,
  name: t.name,
  prefix: t.prefix,
  createdAt: t.createdAt.toISOString(),
  lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
  revokedAt: t.revokedAt?.toISOString() ?? null,
});

/** Tokens de SOLO LECTURA para herramientas externas. Que no escriban lo fija `PermisosGuard`. */
@Injectable()
export class ApiTokensService {
  private readonly logger = new Logger('ApiTokensService');

  constructor(private readonly prisma: PrismaService) {}

  async crear(actor: AuthUser, name: string): Promise<ApiTokenCreated> {
    const token = PREFIJO_TOKEN + randomBytes(48).toString('hex');
    const fila = await this.prisma.apiToken.create({
      data: {
        organizationId: actor.organizationId,
        name,
        tokenHash: sha256(token),
        prefix: token.slice(0, CARACTERES_VISIBLES),
        createdById: actor.userId,
      },
    });
    return { ...vista(fila), token };
  }

  async listar(organizationId: string): Promise<ApiTokenView[]> {
    const filas = await this.prisma.apiToken.findMany({
      where: { organizationId },
      orderBy: { createdAt: 'desc' },
    });
    return filas.map(vista);
  }

  async revocar(organizationId: string, id: string): Promise<ApiTokenView> {
    const fila = await this.prisma.apiToken.findFirst({ where: { id, organizationId } });
    if (!fila) throw new NotFoundException('Token no encontrado');
    if (fila.revokedAt) return vista(fila);
    return vista(
      await this.prisma.apiToken.update({ where: { id }, data: { revokedAt: new Date() } }),
    );
  }

  /** El actor de un token vigente, o `null` si no existe o está revocado. */
  async resolver(raw: string): Promise<AuthUser | null> {
    const fila = await this.prisma.apiToken.findUnique({ where: { tokenHash: sha256(raw) } });
    if (!fila || fila.revokedAt) return null;
    this.anotarUso(fila);
    return {
      userId: `token:${fila.id}`,
      email: '',
      name: fila.name,
      organizationId: fila.organizationId,
      role: 'READER',
      actorType: 'API_TOKEN',
    };
  }

  /** Sin esperar: que no se pueda anotar el uso no puede tumbar la lectura. */
  private anotarUso(fila: ApiToken) {
    const ahora = new Date();
    if (fila.lastUsedAt && ahora.getTime() - fila.lastUsedAt.getTime() < ENFRIAMIENTO_MS) return;
    this.prisma.apiToken
      .update({ where: { id: fila.id }, data: { lastUsedAt: ahora } })
      .catch((e: Error) => this.logger.warn(`No se pudo anotar el uso del token: ${e.message}`));
  }
}
