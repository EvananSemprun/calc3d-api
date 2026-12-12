import { randomUUID } from 'node:crypto';

/**
 * Un Prisma de mentira para levantar la app ENTERA sin base. Cada tabla es un
 * arreglo que respeta el `where` (igualdad, `in`, `not`, rangos): un filtro
 * olvidado devuelve de MÁS, como Postgres. Solo lo usan los tests.
 *
 * ⚠️ No modela defaults ni todas las relaciones: lo que un test necesite, se
 * siembra. Una consulta rara de otro módulo devuelve vacío o 500, nunca 403.
 */
type Fila = Record<string, any>;

const valor = (v: unknown) => (v instanceof Date ? v.getTime() : v);

function cumpleCampo(dato: unknown, cond: unknown): boolean {
  if (cond === undefined) return true;
  if (cond === null || typeof cond !== 'object' || cond instanceof Date) {
    return valor(dato ?? null) === valor(cond);
  }
  const c = cond as Fila;
  if ('in' in c) return c.in.includes(dato);
  if ('not' in c) return valor(dato ?? null) !== valor(c.not);
  const n = valor(dato) as number;
  return (
    (c.gte === undefined || n >= (valor(c.gte) as number)) &&
    (c.lte === undefined || n <= (valor(c.lte) as number)) &&
    (c.lt === undefined || n < (valor(c.lt) as number)) &&
    (c.gt === undefined || n > (valor(c.gt) as number))
  );
}
/** `{ userId_organizationId: { userId, organizationId } }` → sus campos sueltos. */
const aplanar = (where: Fila = {}) =>
  Object.fromEntries(
    Object.entries(where).flatMap(([k, v]) =>
      k.includes('_') && v && typeof v === 'object' ? Object.entries(v) : [[k, v]],
    ),
  );

/** tabla.relación → [tabla de allá, campo de acá, campo de allá, ¿lista?] */
const RELACIONES: Record<string, [string, string, string, boolean]> = {
  'user.memberships': ['membership', 'id', 'userId', true],
  'membership.user': ['user', 'userId', 'id', false],
  'order.payments': ['payment', 'id', 'orderId', true],
  'order.client': ['client', 'clientId', 'id', false],
  'storeProduct.images': ['storeImage', 'id', 'storeProductId', true],
  'storeProduct.optionGroups': ['storeOptionGroup', 'id', 'storeProductId', true],
  'storeProduct.category': ['storeCategory', 'categoryId', 'id', false],
};

export function prismaEnMemoria() {
  const tablas: Record<string, Fila[]> = {};
  const filasDe = (tabla: string) => (tablas[tabla] ??= []);

  const traer = (tabla: string, fila: Fila, args: Fila = {}): Fila => {
    const pedidas = { ...args.include, ...args.select };
    const salida = { ...fila };
    for (const nombre of Object.keys(pedidas)) {
      const rel = RELACIONES[`${tabla}.${nombre}`];
      if (!rel || !pedidas[nombre]) continue;
      const [alla, campoAca, campoAlla, esLista] = rel;
      const hijas = filasDe(alla).filter((h) => h[campoAlla] === fila[campoAca]);
      salida[nombre] = esLista ? hijas : (hijas[0] ?? null);
    }
    return salida;
  };

  const buscar = (tabla: string, args: Fila = {}) => {
    const where = aplanar(args.where);
    const filas = filasDe(tabla).filter((f) =>
      Object.entries(where).every(([k, v]) => cumpleCampo(f[k], v)),
    );
    const [orden] = [args.orderBy ?? []].flat();
    const [campo, sentido] = Object.entries(orden ?? {})[0] ?? [];
    if (campo) {
      filas.sort((a, b) => {
        const [x, y] = [valor(a[campo]), valor(b[campo])] as number[];
        return (x < y ? -1 : x > y ? 1 : 0) * (sentido === 'desc' ? -1 : 1);
      });
    }
    return filas.slice(0, args.take);
  };

  const modelo = (tabla: string) => ({
    findMany: async (a?: Fila) => buscar(tabla, a).map((f) => traer(tabla, f, a)),
    findFirst: async (a?: Fila) => buscar(tabla, a).map((f) => traer(tabla, f, a))[0] ?? null,
    findUnique: async (a?: Fila) => buscar(tabla, a).map((f) => traer(tabla, f, a))[0] ?? null,
    count: async (a?: Fila) => buscar(tabla, a).length,
    create: async (a: Fila) => {
      const propios = Object.entries(a.data).filter(([k]) => !RELACIONES[`${tabla}.${k}`]);
      const fila = { id: randomUUID(), createdAt: new Date(), ...Object.fromEntries(propios) };
      filasDe(tabla).push(fila);
      return traer(tabla, fila, a);
    },
    update: async (a: Fila) => {
      const [fila] = buscar(tabla, a);
      if (!fila) throw new Error(`${tabla}: no hay fila que actualizar`);
      return traer(tabla, Object.assign(fila, a.data), a);
    },
    updateMany: async (a: Fila) => {
      const filas = buscar(tabla, a);
      filas.forEach((f) => Object.assign(f, a.data));
      return { count: filas.length };
    },
    delete: async (a: Fila) => {
      const [fila] = buscar(tabla, a);
      tablas[tabla] = filasDe(tabla).filter((f) => f !== fila);
      return fila;
    },
  });

  const cliente: object = new Proxy(
    {},
    {
      get(_, nombre) {
        if (typeof nombre !== 'string' || nombre === 'then') return undefined;
        if (nombre === '$transaction') {
          return (x: unknown) => (typeof x === 'function' ? x(cliente) : Promise.all(x as []));
        }
        // Los ganchos de Nest (`onModuleInit`…) y `$connect` no hacen nada.
        if (nombre.startsWith('$') || /^(on|before)[A-Z]/.test(nombre)) return undefined;
        return modelo(nombre);
      },
    },
  );
  return { cliente, filasDe };
}
