import { UnauthorizedException } from '@nestjs/common';
import { JwtStrategy } from '../auth/jwt.strategy';
import { AuthService } from '../auth/auth.service';
import * as bcrypt from 'bcryptjs';

/**
 * UNA CUENTA DESACTIVADA NO ENTRA POR NINGUNA PUERTA. El access token dura 15
 * minutos: sin mirar el estado en cada request, alguien desactivado seguiría
 * adentro todo ese rato.
 */
const payload = { sub: 'u1', email: 'a@x.com', organizationId: 'o1', role: 'OPERATOR' as const };
const config = { get: (k: string) => (k === 'JWT_SECRET' ? 'x'.repeat(40) : undefined) } as never;
const hace = (min: number) => new Date(Date.now() - min * 60_000);

function estrategia(membresia: Record<string, unknown> | null) {
  const update = jest.fn().mockResolvedValue({});
  const prisma = {
    membership: {
      findUnique: jest.fn().mockResolvedValue(
        membresia && {
          id: 'm1',
          role: 'OPERATOR',
          status: 'ACTIVE',
          lastSeenAt: new Date(),
          user: { email: 'a@x.com', name: 'Ana' },
          ...membresia,
        },
      ),
      update,
    },
  };
  return { strategy: new JwtStrategy(config, prisma as never), update };
}

describe('JwtStrategy: el access token de una cuenta desactivada', () => {
  it('se rechaza aunque el JWT siga vigente', async () => {
    const { strategy } = estrategia({ status: 'DISABLED' });
    await expect(strategy.validate(payload)).rejects.toThrow('Tu cuenta está desactivada');
  });

  it('el de una cuenta activa entra, con el rol de la BASE y no el del token', async () => {
    const { strategy } = estrategia({ role: 'READER' });
    await expect(strategy.validate(payload)).resolves.toMatchObject({
      userId: 'u1',
      role: 'READER',
      actorType: 'USER',
    });
  });
});

describe('Último acceso', () => {
  it.each([
    ['nunca entró', 1, null],
    ['hace 6 minutos', 1, hace(6)],
    ['hace 4 minutos', 0, hace(4)],
  ])('%s → %i escrituras', async (_caso, veces, lastSeenAt) => {
    const { strategy, update } = estrategia({ lastSeenAt });
    await strategy.validate(payload);
    expect(update).toHaveBeenCalledTimes(veces as number);
  });

  it('si no se puede anotar, el request sigue', async () => {
    const { strategy, update } = estrategia({ lastSeenAt: null });
    update.mockRejectedValue(new Error('base caída'));
    await expect(strategy.validate(payload)).resolves.toBeDefined();
  });
});

describe('AuthService: login y refresh', () => {
  async function servicio(status: 'ACTIVE' | 'DISABLED') {
    const user = {
      id: 'u1',
      email: 'a@x.com',
      passwordHash: await bcrypt.hash('clave-buena', 4),
      memberships: [{ organizationId: 'o1', role: 'OPERATOR', status }],
    };
    const prisma = { user: { findUnique: jest.fn().mockResolvedValue(user) } };
    const jwt = { signAsync: jest.fn().mockResolvedValue('jwt') };
    const tokens = {
      issueRefresh: jest.fn().mockResolvedValue({ token: 'r' }),
      rotateRefresh: jest.fn().mockResolvedValue({ userId: 'u1', token: 'r2' }),
    };
    return new AuthService(prisma as never, jwt as never, tokens as never, {} as never);
  }
  const credenciales = { email: 'a@x.com', password: 'clave-buena' };

  it('una cuenta desactivada no inicia sesión', async () => {
    const s = await servicio('DISABLED');
    await expect(s.login(credenciales)).rejects.toThrow(
      new UnauthorizedException('Tu cuenta está desactivada'),
    );
  });

  it('con la contraseña mala no revela que está desactivada', async () => {
    const s = await servicio('DISABLED');
    await expect(s.login({ ...credenciales, password: 'otra' })).rejects.toThrow(
      'Correo o contraseña incorrectos',
    );
  });

  it('una cuenta desactivada no renueva la sesión', async () => {
    const s = await servicio('DISABLED');
    await expect(s.refresh('r')).rejects.toThrow('Tu cuenta está desactivada');
  });

  it('una activa hace las dos cosas', async () => {
    const s = await servicio('ACTIVE');
    await expect(s.login(credenciales)).resolves.toMatchObject({ user: { role: 'OPERATOR' } });
    await expect(s.refresh('r')).resolves.toMatchObject({ refreshToken: 'r2' });
  });
});
