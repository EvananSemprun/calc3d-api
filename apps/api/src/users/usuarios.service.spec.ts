import * as bcrypt from 'bcryptjs';
import type { AuthUser } from '../common/auth-user';
import { TokenService } from '../auth/token.service';
import { quedaAlgunDuenoActivo, UsuariosService } from './usuarios.service';

type Fila = Record<string, any>;
const cumple = (f: Fila, w: Fila) => Object.entries(w).every(([k, v]) => f[k] === v);

/** Respeta el `where`: un filtro de organización olvidado devuelve de MÁS. */
function baseFalsa() {
  const usuarios: Fila[] = [
    { id: 'dueno', name: 'Dueño', email: 'd@x.com', passwordHash: 'h1' },
    { id: 'ana', name: 'Ana', email: 'ana@x.com', passwordHash: 'h2' },
    { id: 'ajeno', name: 'Ajeno', email: 'ajeno@y.com', passwordHash: 'h3' },
  ];
  const fila = (userId: string, organizationId: string, role: string) => ({
    id: `m-${userId}`,
    userId,
    organizationId,
    role,
    status: 'ACTIVE',
    disabledAt: null,
    lastSeenAt: null,
    createdAt: new Date('2026-12-01T12:00:00Z'),
  });
  const membresias: Fila[] = [
    fila('dueno', 'o1', 'OWNER'),
    fila('ana', 'o1', 'OPERATOR'),
    fila('ajeno', 'o2', 'READER'),
  ];
  const sesiones: Fila[] = [
    { id: 's1', userId: 'ana', revokedAt: null },
    { id: 's2', userId: 'dueno', revokedAt: null },
  ];
  const conUsuario = (m: Fila) => ({ ...m, user: usuarios.find((u) => u.id === m.userId) });
  const prisma = {
    user: {
      findUnique: async ({ where }: Fila) => usuarios.find((u) => cumple(u, where)) ?? null,
      create: async ({ data }: Fila) => {
        const { memberships, ...u } = data;
        const id = `u${usuarios.length + 1}`;
        usuarios.push({ id, ...u });
        membresias.push({ ...fila(id, '', ''), ...memberships.create });
        return { id, ...u, memberships: membresias.filter((m) => m.userId === id) as Fila[] };
      },
      update: async ({ where, data }: Fila) =>
        Object.assign(usuarios.find((u) => cumple(u, where))!, data),
    },
    membership: {
      findMany: async ({ where }: Fila) => membresias.filter((m) => cumple(m, where)).map(conUsuario),
      findFirst: async ({ where }: Fila) => {
        const m = membresias.find((x) => cumple(x, where));
        return m ? conUsuario(m) : null;
      },
      update: async ({ where, data }: Fila) =>
        conUsuario(Object.assign(membresias.find((m) => cumple(m, where))!, data)),
    },
    refreshToken: {
      updateMany: async ({ where, data }: Fila) => {
        sesiones.filter((s) => cumple(s, where)).forEach((s) => Object.assign(s, data));
      },
    },
  };
  const service = new UsuariosService(prisma as never, new TokenService(prisma as never));
  return { service, usuarios, membresias, sesiones };
}

const actor: AuthUser = {
  userId: 'dueno', email: 'd@x.com', name: 'Dueño', organizationId: 'o1', role: 'OWNER', actorType: 'USER',
};
const nueva = { name: 'Luis', email: 'luis@x.com', password: 'clave-larga', role: 'READER' as const };

describe('El Dueño gestiona los usuarios', () => {
  let b: ReturnType<typeof baseFalsa>;
  beforeEach(() => (b = baseFalsa()));
  const membresia = (userId: string) => b.membresias.find((m) => m.userId === userId)!;

  it('crea la cuenta en SU organización con el rol pedido y la contraseña hasheada', async () => {
    const vista = await b.service.crear(actor, nueva);
    expect(vista).toMatchObject({ name: 'Luis', role: 'READER', status: 'ACTIVE', esTuCuenta: false });
    expect(membresia(vista.id)).toMatchObject({ organizationId: 'o1', role: 'READER' });
    const { passwordHash } = b.usuarios.find((u) => u.id === vista.id)!;
    expect(await bcrypt.compare('clave-larga', passwordHash)).toBe(true);
  });

  it('un correo repetido se rechaza', async () => {
    await expect(b.service.crear(actor, { ...nueva, email: 'ana@x.com' })).rejects.toMatchObject({
      status: 409, message: 'Ya existe una cuenta con ese correo',
    });
  });

  it('lista solo los de su organización, sin la contraseña', async () => {
    const lista = await b.service.listar(actor);
    expect(lista.map((u) => [u.id, u.esTuCuenta])).toEqual([['dueno', true], ['ana', false]]);
    expect(JSON.stringify(lista)).not.toMatch(/hash|h1|h2/i);
  });

  it('desactivar marca la cuenta y cierra sus sesiones, no las de otro', async () => {
    await b.service.desactivar(actor, 'ana');
    expect(membresia('ana')).toMatchObject({ status: 'DISABLED', disabledAt: expect.any(Date) });
    expect(b.sesiones.map((s) => s.revokedAt !== null)).toEqual([true, false]);
  });

  it('reactivar la deja entrar de nuevo', async () => {
    await b.service.desactivar(actor, 'ana');
    await b.service.reactivar(actor, 'ana');
    expect(membresia('ana')).toMatchObject({ status: 'ACTIVE', disabledAt: null });
  });

  it('una contraseña nueva reemplaza la vieja y cierra sus sesiones', async () => {
    await b.service.ponerPassword(actor, 'ana', 'otra-clave-larga');
    expect(await bcrypt.compare('otra-clave-larga', b.usuarios[1].passwordHash)).toBe(true);
    expect(b.sesiones[0].revokedAt).not.toBeNull();
  });

  it('cambia el rol de otro', async () => {
    await expect(b.service.cambiarRol(actor, 'ana', 'READER')).resolves.toMatchObject({ role: 'READER' });
  });

  it('no se toca a sí mismo: se quedaría afuera', async () => {
    await expect(b.service.desactivar(actor, 'dueno')).rejects.toMatchObject({
      status: 400, message: 'No puedes desactivar tu propia cuenta.',
    });
    await expect(b.service.cambiarRol(actor, 'dueno', 'READER')).rejects.toMatchObject({
      status: 400, message: 'No puedes cambiar tu propio rol.',
    });
    expect(membresia('dueno')).toMatchObject({ role: 'OWNER', status: 'ACTIVE' });
  });

  it.each(['cambiarRol', 'desactivar', 'reactivar', 'ponerPassword'] as const)(
    '%s no alcanza a un usuario de otra organización',
    async (metodo) => {
      const llamar = (a: AuthUser) =>
        (b.service[metodo] as (a: AuthUser, id: string, x: string) => Promise<unknown>)(a, 'ajeno', 'OPERATOR');
      await expect(llamar(actor)).rejects.toMatchObject({ status: 404 });
      expect(membresia('ajeno')).toMatchObject({ role: 'READER', status: 'ACTIVE' });
      expect(b.usuarios[2].passwordHash).toBe('h3');
      // El hermano: desde su organización sí se alcanza.
      b.membresias.push({ ...membresia('dueno'), id: 'm9', organizationId: 'o2', userId: 'otro' });
      await expect(llamar({ ...actor, organizationId: 'o2', userId: 'otro' })).resolves.toBeDefined();
    },
  );
});

describe('quedaAlgunDuenoActivo', () => {
  const m = (userId: string, role: 'OWNER' | 'OPERATOR', status: 'ACTIVE' | 'DISABLED' = 'ACTIVE') => ({ userId, role, status });

  it('con un solo dueño activo no se lo puede bajar ni desactivar', () => {
    const equipo = [m('a', 'OWNER'), m('b', 'OWNER', 'DISABLED'), m('c', 'OPERATOR')];
    expect(quedaAlgunDuenoActivo(equipo, { userId: 'a', role: 'OPERATOR' })).toBe(false);
    expect(quedaAlgunDuenoActivo(equipo, { userId: 'a', status: 'DISABLED' })).toBe(false);
  });

  it('con dos, sí', () => {
    const equipo = [m('a', 'OWNER'), m('b', 'OWNER')];
    expect(quedaAlgunDuenoActivo(equipo, { userId: 'a', role: 'OPERATOR' })).toBe(true);
    expect(quedaAlgunDuenoActivo(equipo, { userId: 'a', status: 'DISABLED' })).toBe(true);
  });
});
