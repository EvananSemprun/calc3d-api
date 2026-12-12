import { ForbiddenException, Get, Logger, Patch, Post, type CallHandler, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { lastValueFrom, of, throwError } from 'rxjs';
import type { AuthUser } from '../common/auth-user';
import { Entidad, Permiso } from '../permisos/decoradores';
import { ActividadInterceptor } from './actividad.interceptor';
import { ActividadService } from './actividad.service';

type Fila = Record<string, any>;

/** Tabla en memoria que respeta el `where`, el orden y la paginación. */
function baseFalsa() {
  const filas: Fila[] = [];
  const pasa = (f: Fila, w: Fila) =>
    Object.entries(w).every(([k, v]) => {
      if (v === undefined) return true;
      if (k !== 'createdAt') return f[k] === v;
      return (!v.gte || f.createdAt >= v.gte) && (!v.lt || f.createdAt < v.lt);
    });
  const activityLog = {
    create: jest.fn(async ({ data }: Fila) => {
      const fila = { id: `a${filas.length + 1}`, createdAt: new Date(), ...data };
      filas.push(fila);
      return fila;
    }),
    findMany: jest.fn(async ({ where, take, cursor, skip }: Fila) => {
      const orden = filas
        .filter((f) => pasa(f, where))
        .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));
      const desde = cursor ? orden.findIndex((f) => f.id === cursor.id) + (skip ?? 0) : 0;
      return orden.slice(desde, desde + take);
    }),
  };
  return { filas, activityLog };
}

@Entidad('order')
class Encargos {
  @Get() ver() {}
  @Permiso('orders.create') @Post() crear() {}
  @Permiso('orders.update') @Patch() editar() {}
  @Permiso('calc.preview') @Post() calcular() {}
}
class Gastos {
  @Permiso('expenses.manage') @Post() crear() {}
}

const operador: AuthUser = {
  userId: 'u2', email: 'a@x.com', name: 'Ana', organizationId: 'o1', role: 'OPERATOR', actorType: 'USER',
};

describe('ActividadInterceptor', () => {
  let base: ReturnType<typeof baseFalsa>;
  let interceptor: ActividadInterceptor;
  beforeEach(() => {
    base = baseFalsa();
    interceptor = new ActividadInterceptor(new Reflector(), new ActividadService(base as never));
  });

  async function pedir(
    clase: new () => object,
    metodo: string,
    verbo: string,
    next: CallHandler,
    { params = {}, user = operador as AuthUser | undefined } = {},
  ) {
    const ctx = {
      getHandler: () => (clase.prototype as Fila)[metodo],
      getClass: () => clase,
      switchToHttp: () => ({
        getRequest: () => ({ method: verbo, originalUrl: '/api/orders/o7?token=x', params, user }),
      }),
    } as unknown as ExecutionContext;
    return lastValueFrom(interceptor.intercept(ctx, next));
  }
  const ok = (respuesta: unknown): CallHandler => ({ handle: () => of(respuesta) });

  it('una escritura que sale bien deja quién, qué y sobre qué', async () => {
    await pedir(Encargos, 'editar', 'PATCH', ok({ id: 'otro' }), { params: { id: 'o7' } });
    expect(base.filas).toEqual([
      expect.objectContaining({
        organizationId: 'o1',
        userId: 'u2',
        actorName: 'Ana',
        actorRole: 'OPERATOR',
        action: 'orders.update',
        entityType: 'order',
        entityId: 'o7',
        // Sin la query: podría llevar datos que no van en un registro.
        path: '/api/orders/o7',
      }),
    ]);
  });

  it('al crear, el id sale de la respuesta', async () => {
    await pedir(Encargos, 'crear', 'POST', ok({ id: 'nuevo' }));
    expect(base.filas[0]).toMatchObject({ action: 'orders.create', entityId: 'nuevo' });
  });

  it('si el controller no dice qué registro toca, no se inventa un enlace', async () => {
    await pedir(Gastos, 'crear', 'POST', ok({ id: 'g1' }));
    expect(base.filas[0]).toMatchObject({ entityType: null, entityId: null });
  });

  it('lo que falla no deja fila', async () => {
    const falla: CallHandler = { handle: () => throwError(() => new ForbiddenException('no')) };
    await expect(pedir(Encargos, 'editar', 'PATCH', falla)).rejects.toThrow('no');
    expect(base.filas).toEqual([]);
  });

  it('leer y calcular no son cambios', async () => {
    await pedir(Encargos, 'ver', 'GET', ok([]));
    await pedir(Encargos, 'calcular', 'POST', ok({}));
    expect(base.filas).toEqual([]);
  });

  it('una ruta pública (sin usuario) no se registra', async () => {
    const r = pedir(Encargos, 'crear', 'POST', ok({ id: 'x' }), { user: undefined });
    await expect(r).resolves.toEqual({ id: 'x' });
  });

  it('si no se puede escribir el registro, la respuesta sale igual', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    base.activityLog.create.mockRejectedValue(new Error('base caída'));
    await expect(pedir(Encargos, 'crear', 'POST', ok({ id: 'x' }))).resolves.toEqual({ id: 'x' });
  });
});

describe('ActividadService.listar', () => {
  const fila = (id: string, extra: Fila = {}): Fila => ({
    id, organizationId: 'o1', userId: 'u2', actorName: 'Ana', actorRole: 'OPERATOR', action: 'orders.create',
    method: 'POST', path: '/api/orders', entityType: 'order', entityId: 'x',
    createdAt: new Date('2026-12-10T15:00:00Z'), ...extra,
  });
  const con = (...filas: Fila[]) => {
    const base = baseFalsa();
    base.filas.push(...filas);
    return new ActividadService(base as never);
  };
  const ids = async (s: ActividadService, org: string, q = {}) => (await s.listar(org, q)).items.map((i) => i.id);

  it('solo la de su organización, y cada una ve la suya', async () => {
    const s = con(fila('a'), fila('b', { organizationId: 'o2' }));
    expect(await ids(s, 'o1')).toEqual(['a']);
    expect(await ids(s, 'o2')).toEqual(['b']);
  });

  it('filtra por rol y por persona', async () => {
    const s = con(fila('a'), fila('b', { actorRole: 'OWNER', userId: 'u1' }));
    expect(await ids(s, 'o1', { role: 'OPERATOR' })).toEqual(['a']);
    expect(await ids(s, 'o1', { userId: 'u1' })).toEqual(['b']);
  });

  it('el día es el de Venezuela: las 21:00 del 10 son la 01:00 UTC del 11', async () => {
    const s = con(
      fila('noche', { createdAt: new Date('2026-12-11T01:00:00Z') }),
      fila('anterior', { createdAt: new Date('2026-12-10T03:59:00Z') }),
    );
    expect(await ids(s, 'o1', { from: '2026-12-10', to: '2026-12-10' })).toEqual(['noche']);
  });

  it('pagina de a 50 sin repetir ni saltear', async () => {
    const s = con(...Array.from({ length: 51 }, (_, i) => fila(String(i).padStart(3, '0'))));
    const uno = await s.listar('o1', {});
    expect(uno.items).toHaveLength(50);
    const dos = await s.listar('o1', { cursor: uno.nextCursor! });
    expect(dos.items.map((i) => i.id)).toEqual(['000']);
    expect(dos.nextCursor).toBeNull();
  });
});
