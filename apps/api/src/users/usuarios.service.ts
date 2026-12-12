import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Membership, MembershipStatus } from '@prisma/client';
import type { Rol, UserCreateDto, UserView } from '@calc3d/shared';
import * as bcrypt from 'bcryptjs';
import { cuentaActiva } from '../auth/cuenta-activa';
import { TokenService } from '../auth/token.service';
import type { AuthUser } from '../common/auth-user';
import { PrismaService } from '../prisma/prisma.service';

type Miembro = Pick<Membership, 'userId' | 'role' | 'status'>;

/** ¿Queda alguien que pueda administrar la cuenta después de este cambio? */
export function quedaAlgunDuenoActivo(
  miembros: Miembro[],
  cambio: { userId: string; role?: Rol; status?: MembershipStatus },
): boolean {
  return miembros
    .map((m) => (m.userId === cambio.userId ? { ...m, ...cambio } : m))
    .some((m) => m.role === 'OWNER' && cuentaActiva(m));
}

const CON_USUARIO = { user: { select: { name: true, email: true } } } as const;

/** Los usuarios de la organización. Solo los gestiona el Dueño (`users.manage`). */
@Injectable()
export class UsuariosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
  ) {}

  async listar(actor: AuthUser): Promise<UserView[]> {
    const miembros = await this.prisma.membership.findMany({
      where: { organizationId: actor.organizationId },
      include: CON_USUARIO,
      orderBy: { createdAt: 'asc' },
    });
    return miembros.map((m) => this.vista(actor, m));
  }

  async crear(actor: AuthUser, dto: UserCreateDto): Promise<UserView> {
    if (await this.prisma.user.findUnique({ where: { email: dto.email } })) {
      throw new ConflictException('Ya existe una cuenta con ese correo');
    }
    const user = await this.prisma.user.create({
      data: {
        name: dto.name,
        email: dto.email,
        passwordHash: await bcrypt.hash(dto.password, 10),
        memberships: { create: { organizationId: actor.organizationId, role: dto.role } },
      },
      include: { memberships: true },
    });
    return this.vista(actor, { ...user.memberships[0], user });
  }

  async cambiarRol(actor: AuthUser, userId: string, role: Rol): Promise<UserView> {
    if (userId === actor.userId) throw new BadRequestException('No puedes cambiar tu propio rol.');
    return this.cambiar(actor, userId, { role });
  }

  /**
   * INSTANTÁNEO: la sesión abierta cae en el siguiente request porque
   * `JwtStrategy` mira el estado, y sin refresh tokens no puede renovarse.
   */
  async desactivar(actor: AuthUser, userId: string): Promise<UserView> {
    if (userId === actor.userId) {
      throw new BadRequestException('No puedes desactivar tu propia cuenta.');
    }
    const vista = await this.cambiar(actor, userId, { status: 'DISABLED', disabledAt: new Date() });
    await this.tokens.revokeAllForUser(userId);
    return vista;
  }

  reactivar(actor: AuthUser, userId: string): Promise<UserView> {
    return this.cambiar(actor, userId, { status: 'ACTIVE', disabledAt: null });
  }

  async ponerPassword(actor: AuthUser, userId: string, password: string): Promise<{ ok: true }> {
    await this.miembro(actor, userId);
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: await bcrypt.hash(password, 10) },
    });
    await this.tokens.revokeAllForUser(userId);
    return { ok: true };
  }

  private async cambiar(
    actor: AuthUser,
    userId: string,
    data: { role?: Rol; status?: MembershipStatus; disabledAt?: Date | null },
  ): Promise<UserView> {
    const miembro = await this.miembro(actor, userId);
    const todos = await this.prisma.membership.findMany({
      where: { organizationId: actor.organizationId },
    });
    if (!quedaAlgunDuenoActivo(todos, { userId, ...data })) {
      throw new BadRequestException('La organización necesita al menos un Dueño activo.');
    }
    const guardado = await this.prisma.membership.update({
      where: { id: miembro.id },
      data,
      include: CON_USUARIO,
    });
    return this.vista(actor, guardado);
  }

  /** Por membresía de la organización de quien pide, nunca por el id solo. */
  private async miembro(actor: AuthUser, userId: string) {
    const miembro = await this.prisma.membership.findFirst({
      where: { userId, organizationId: actor.organizationId },
    });
    if (!miembro) throw new NotFoundException('Usuario no encontrado');
    return miembro;
  }

  private vista(
    actor: AuthUser,
    m: Membership & { user: { name: string | null; email: string } },
  ): UserView {
    return {
      id: m.userId,
      name: m.user.name ?? m.user.email,
      email: m.user.email,
      role: m.role,
      status: m.status,
      lastSeenAt: m.lastSeenAt?.toISOString() ?? null,
      createdAt: m.createdAt.toISOString(),
      esTuCuenta: m.userId === actor.userId,
    };
  }
}
