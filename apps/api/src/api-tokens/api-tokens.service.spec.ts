import { NotFoundException, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash } from 'node:crypto';
import type { AuthUser } from '../common/auth-user';
import { AutenticacionGuard } from '../permisos/autenticacion.guard';
import { ApiTokensService } from './api-tokens.service';

/** Tabla en memoria que respeta el `where`: un filtro olvidado devuelve de MÁS. */
function baseFalsa() {
  const filas: Record<string, unknown>[] = [];
  const cumple = (f: Record<string, unknown>, w: Record<string, unknown>) =>
    Object.entries(w).every(([k, v]) => f[k] === v);
  const apiToken = {
    create: jest.fn(async ({ data }) => {
      const fila = {
        id: `t${filas.length + 1}`,
        createdAt: new Date(),
        lastUsedAt: null,
        revokedAt: null,
        ...data,
      };
      filas.push(fila);
      return fila;
    }),
    findMany: jest.fn(async ({ where }) => filas.filter((f) => cumple(f, where))),
    findFirst: jest.fn(async ({ where }) => filas.find((f) => cumple(f, where)) ?? null),
    findUnique: jest.fn(async ({ where }) => filas.find((f) => cumple(f, where)) ?? null),
    update: jest.fn(async ({ where, data }) =>
      Object.assign(filas.find((f) => cumple(f, where)) as object, data),
    ),
  };
  return { filas, apiToken };
}

const dueno: AuthUser = {
  userId: 'u1',
  email: 'd@x.com',
  name: 'Dueño',
  organizationId: 'o1',
  role: 'OWNER',
  actorType: 'USER',
};

describe('Tokens de API', () => {
  let base: ReturnType<typeof baseFalsa>;
  let service: ApiTokensService;
  beforeEach(() => {
    base = baseFalsa();
    service = new ApiTokensService(base as never);
  });

  it('se muestra completo al crearlo y en la base queda solo el hash', async () => {
    const creado = await service.crear(dueno, 'Reporte');
    expect(creado.token).toMatch(/^c3d_ro_[a-f0-9]{96}$/);
    expect(base.filas[0].tokenHash).toBe(createHash('sha256').update(creado.token).digest('hex'));
    expect(JSON.stringify(base.filas[0])).not.toContain(creado.token);
  });

  it('el listado no trae ni el token ni el hash', async () => {
    const { token } = await service.crear(dueno, 'Reporte');
    const lista = await service.listar('o1');
    expect(lista).toHaveLength(1);
    expect(Object.keys(lista[0]).sort()).toEqual(
      ['createdAt', 'id', 'lastUsedAt', 'name', 'prefix', 'revokedAt'],
    );
    expect(JSON.stringify(lista)).not.toContain(token);
    expect(token.startsWith(lista[0].prefix)).toBe(true);
    expect(lista[0].prefix.length).toBeLessThan(20);
  });

  it('vigente entra como Lector; revocado deja de servir al instante', async () => {
    const { token, id } = await service.crear(dueno, 'Reporte');
    await expect(service.resolver(token)).resolves.toMatchObject({
      organizationId: 'o1',
      role: 'READER',
      actorType: 'API_TOKEN',
      name: 'Reporte',
    });
    await service.revocar('o1', id);
    await expect(service.resolver(token)).resolves.toBeNull();
  });

  it('un token inventado no entra', async () => {
    await service.crear(dueno, 'Reporte');
    await expect(service.resolver(`c3d_ro_${'a'.repeat(96)}`)).resolves.toBeNull();
  });

  it('no se puede revocar el de otra organización, y sigue sirviendo', async () => {
    const { token, id } = await service.crear(dueno, 'Reporte');
    await expect(service.revocar('o2', id)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.resolver(token)).resolves.not.toBeNull();
    await expect(service.listar('o2')).resolves.toEqual([]);
  });

  it('revocar dos veces conserva la primera fecha', async () => {
    const { id } = await service.crear(dueno, 'Reporte');
    const uno = await service.revocar('o1', id);
    await expect(service.revocar('o1', id)).resolves.toEqual(uno);
  });

  it('anota el último uso, pero no en cada request', async () => {
    const { token } = await service.crear(dueno, 'Reporte');
    await service.resolver(token);
    await service.resolver(token);
    expect(base.apiToken.update).toHaveBeenCalledTimes(1);
    expect(base.filas[0].lastUsedAt).toBeInstanceOf(Date);
  });
});

describe('AutenticacionGuard con un token de API', () => {
  const pedir = async (header: string, service: ApiTokensService) => {
    const req: { headers: Record<string, string>; user?: AuthUser } = {
      headers: { authorization: header },
    };
    const ctx = {
      getHandler: () => () => undefined,
      getClass: () => class {},
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({}) }),
    } as unknown as ExecutionContext;
    await new AutenticacionGuard(new Reflector(), service).canActivate(ctx);
    return req.user;
  };

  it('deja pasar uno vigente con su actor, y 401 al revocarlo', async () => {
    const service = new ApiTokensService(baseFalsa() as never);
    const { token, id } = await service.crear(dueno, 'Reporte');
    await expect(pedir(`Bearer ${token}`, service)).resolves.toMatchObject({ actorType: 'API_TOKEN' });
    await service.revocar('o1', id);
    await expect(pedir(`Bearer ${token}`, service)).rejects.toThrow(
      new UnauthorizedException('Token inválido o revocado'),
    );
  });
});
