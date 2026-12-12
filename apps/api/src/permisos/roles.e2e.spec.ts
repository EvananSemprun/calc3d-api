import { Logger, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import type { AddressInfo } from 'node:net';
import { ETIQUETA_ACCION, NOMBRE_ROL, puede, type Accion, type Rol } from '@calc3d/shared';
import { AuthService } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { PERMISO_KEY, PUBLICA_KEY, SOLO_DUENO_KEY } from './decoradores';
import { prismaEnMemoria } from './test/prisma-en-memoria';
import { rutasDelProyecto, type Ruta } from './test/rutas-del-proyecto';

/**
 * LAS PRUEBAS DEL PEDIDO, contra la app REAL: el `AppModule` entero, los guards
 * globales, los pipes y los servicios de verdad, por HTTP. Lo único falso es la
 * base. Si alguien saca un guard del módulo, esto es lo que se cae.
 */
// Antes de importar AppModule: `ConfigModule` lee el `.env` de quien corre los
// tests, y acá no puede salir nada a R2, a Resend ni firmarse con un secreto real.
Object.assign(process.env, {
  JWT_SECRET: 'secreto-de-prueba-de-mas-de-32-caracteres',
  NODE_ENV: 'test',
  RESEND_API_KEY: '',
  R2_ACCOUNT_ID: '',
  R2_ACCESS_KEY_ID: '',
  R2_SECRET_ACCESS_KEY: '',
  R2_BUCKET: '',
  GENERATOR_URL: '',
  GENERATOR_PASS_SECRET: '',
});

const ORG = 'org-1';
const CLAVE = 'clave-de-prueba';
const USUARIOS: Record<Rol, { id: string; email: string; name: string }> = {
  OWNER: { id: 'dueno', email: 'dueno@prueba.test', name: 'Dueño' },
  OPERATOR: { id: 'oper', email: 'oper@prueba.test', name: 'Olga' },
  READER: { id: 'lector', email: 'lector@prueba.test', name: 'Leo' },
};

const meta = <T>(clave: string, r: Ruta): T | undefined =>
  Reflect.getMetadata(clave, r.handler) ?? Reflect.getMetadata(clave, r.controller);
const CON_SESION = rutasDelProyecto().filter((r) => !meta(PUBLICA_KEY, r));
const LEEN = CON_SESION.filter((r) => r.verbo === 'GET');
const ESCRIBEN = CON_SESION.filter((r) => r.verbo !== 'GET');

describe('Roles, tokens y actividad, por HTTP', () => {
  let app: INestApplication;
  let url: string;
  const base = prismaEnMemoria();
  const jwt = {} as Record<Rol, string>;
  const fetchReal = globalThis.fetch;

  beforeAll(async () => {
    for (const n of ['log', 'warn', 'error'] as const) jest.spyOn(Logger.prototype, n).mockImplementation();
    // Nada sale a internet (las tasas se consultan afuera): solo a esta app.
    globalThis.fetch = ((u: string, o?: RequestInit) =>
      String(u).startsWith('http://127.0.0.1')
        ? fetchReal(u, o)
        : Promise.reject(new Error('sin red'))) as typeof fetch;

    const passwordHash = await bcrypt.hash(CLAVE, 4);
    for (const [role, u] of Object.entries(USUARIOS)) {
      base.filasDe('user').push({ ...u, passwordHash });
      base.filasDe('membership').push({
        id: `m-${u.id}`, userId: u.id, organizationId: ORG, role, status: 'ACTIVE',
        disabledAt: null, lastSeenAt: null, createdAt: new Date(),
      });
    }
    base.filasDe('client').push({ id: 'c1', organizationId: ORG, name: 'Cliente', phone: null });
    base.filasDe('storeProduct').push({
      id: 'publicado', organizationId: ORG, name: 'Llavero', slug: 'llavero', visible: true, priceUsd: 5,
      compareAtUsd: null, minQty: 1, priceTiers: [], input: null, publishedAt: new Date(), position: 0,
      createdAt: new Date(), specs: [],
    });
    base.filasDe('order').push({
      id: 'entregado', organizationId: ORG, clientId: 'c1', code: 7, status: 'DELIVERED', lines: [],
      currencyLabel: null, createdAt: new Date(),
    });

    const { AppModule } = await import('../app.module');
    const modulo = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(base.cliente)
      .compile();
    app = modulo.createNestApplication({ logger: false });
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api`;
    for (const rol of ['OWNER', 'OPERATOR', 'READER'] as const) jwt[rol] = await entrar(rol);
  }, 120_000);

  afterAll(async () => {
    globalThis.fetch = fetchReal;
    await app?.close();
    jest.restoreAllMocks();
  });

  const sesion = (rol: Rol) =>
    app.get(AuthService, { strict: false }).login({ email: USUARIOS[rol].email, password: CLAVE });
  const entrar = async (rol: Rol) => (await sesion(rol)).accessToken;

  async function pedir(credencial: string | null, verbo: string, path: string, cuerpo?: unknown) {
    const r = await fetch(url + path, {
      method: verbo,
      headers: {
        'content-type': 'application/json',
        ...(credencial && { authorization: `Bearer ${credencial}` }),
      },
      ...(verbo !== 'GET' && { body: JSON.stringify(cuerpo ?? {}) }),
    });
    const texto = await r.text();
    let json: any = null;
    try {
      json = JSON.parse(texto);
    } catch {
      // Un PDF o un Excel: acá solo importa el código.
    }
    return { status: r.status, json };
  }
  const concreta = (path: string) => path.replace(/:(\w+)/g, 'x');
  const recorrer = async (credencial: string | null, rutas: Ruta[]) => {
    const salida: Record<string, number> = {};
    for (const r of rutas) {
      salida[`${r.verbo} ${r.path}`] = (await pedir(credencial, r.verbo, concreta(r.path))).status;
    }
    return salida;
  };
  const conEstado = (r: Record<string, number>, si: (s: number) => boolean) =>
    Object.keys(r).filter((k) => si(r[k]));

  it('sin sesión, ninguna ruta del panel contesta', async () => {
    expect(conEstado(await recorrer(null, CON_SESION), (s) => s !== 401)).toEqual([]);
  }, 60_000);

  describe('Lector', () => {
    it('ve todo, menos lo que es solo del Dueño', async () => {
      const prohibidas = conEstado(await recorrer(jwt.READER, LEEN), (s) => s === 401 || s === 403);
      const delDueno = LEEN.filter((r) => meta(SOLO_DUENO_KEY, r)).map((r) => `GET ${r.path}`);
      expect(prohibidas.sort()).toEqual(delDueno.sort());
      expect(delDueno.sort()).toEqual(['GET /activity', 'GET /api-tokens', 'GET /users']);
    }, 60_000);

    it('cualquier escritura da 403, con el motivo', async () => {
      const deNegocio = ESCRIBEN.filter((r) => !puede('READER', meta<Accion>(PERMISO_KEY, r)!));
      expect(deNegocio.length).toBeGreaterThan(100);
      for (const r of deNegocio) {
        const { status, json } = await pedir(jwt.READER, r.verbo, concreta(r.path));
        const motivo = meta(SOLO_DUENO_KEY, r)
          ? 'Esta sección es solo del Dueño.'
          : `Tu rol (${NOMBRE_ROL.READER}) no puede ${ETIQUETA_ACCION[meta<Accion>(PERMISO_KEY, r)!].permiso}.`;
        expect([r.verbo, r.path, status, json.message]).toEqual([r.verbo, r.path, 403, motivo]);
      }
    }, 60_000);
  });

  describe('Operador', () => {
    it('crea un encargo y le registra un abono', async () => {
      const encargo = await pedir(jwt.OPERATOR, 'POST', '/orders', {
        clientId: 'c1',
        lines: [{ description: 'Llavero', quantity: 2, unit: 'u', unitPrice: 5 }],
      });
      expect(encargo.status).toBe(201);
      const abono = await pedir(jwt.OPERATOR, 'POST', `/orders/${encargo.json.id}/payments`, {
        date: '2026-12-12',
        amount: 4,
      });
      expect(abono.status).toBe(201);
      expect(abono.json).toMatchObject({ total: 10, paid: 4, balance: 6 });
    });

    it('crea un producto, y nace en borrador aunque pida publicarlo', async () => {
      const r = await pedir(jwt.OPERATOR, 'POST', '/store/products', { name: 'Uva', priceUsd: 3, visible: true });
      expect(r.status).toBe(201);
      expect(r.json.visible).toBe(false);
    });

    it('corrige el texto de un publicado, pero no su precio', async () => {
      const path = '/store/products/publicado';
      const precio = await pedir(jwt.OPERATOR, 'PATCH', path, { priceUsd: 1 });
      expect([precio.status, precio.json.message]).toEqual([
        403,
        'Tu rol (Operador) no puede cambiar el precio de un producto publicado.',
      ]);
      expect((await pedir(jwt.OPERATOR, 'PATCH', path, { summary: 'De PLA', priceUsd: 5 })).status).toBe(200);
      expect(base.filasDe('storeProduct')[0]).toMatchObject({ priceUsd: 5, summary: 'De PLA' });
    });

    it.each([
      ['borrar un encargo', 'DELETE', '/orders/entregado', undefined],
      ['cancelarlo', 'PATCH', '/orders/entregado', { status: 'CANCELLED' }],
      ['ocultar un producto', 'PATCH', '/store/products/publicado', { visible: false }],
      ['registrar un pago al dueño', 'POST', '/cash/movements', { type: 'WITHDRAWAL', date: '2026-12-12', amount: 5 }],
      ['cambiar una tasa', 'PUT', '/exchange-rates', { label: 'BCV', currencyCode: 'VES', rate: 1 }],
      ['crear usuarios', 'POST', '/users', { name: 'X', email: 'x@x.com', password: '12345678', role: 'OWNER' }],
      ['cambiarse el rol', 'PATCH', '/users/oper/role', { role: 'OWNER' }],
      ['ver la actividad', 'GET', '/activity', undefined],
    ])('%s → 403', async (_que, verbo, path, cuerpo) => {
      expect((await pedir(jwt.OPERATOR, verbo, path, cuerpo)).status).toBe(403);
      expect(base.filasDe('order').find((o) => o.id === 'entregado')?.status).toBe('DELIVERED');
      expect(base.filasDe('membership').map((m) => m.role)).toEqual(['OWNER', 'OPERATOR', 'READER']);
    });

    it('el rol no se cuela por el perfil propio', async () => {
      await pedir(jwt.OPERATOR, 'PATCH', '/users/me', { name: 'Olga', role: 'OWNER' });
      expect((await pedir(jwt.OPERATOR, 'GET', '/auth/me')).json.role).toBe('OPERATOR');
    });
  });

  it('un token de solo lectura lee, no escribe, y revocado muere al instante', async () => {
    const creado = await pedir(jwt.OWNER, 'POST', '/api-tokens', { name: 'Reporte' });
    expect(creado.status).toBe(201);
    const { id, token } = creado.json as { id: string; token: string };
    expect((await pedir(token, 'GET', '/orders')).status).toBe(200);

    const escrituras = await recorrer(token, ESCRIBEN);
    expect(conEstado(escrituras, (s) => s !== 403)).toEqual([]);
    for (const path of ['/users', '/api-tokens', '/activity', '/auth/me', '/users/me']) {
      expect([path, (await pedir(token, 'GET', path)).status]).toEqual([path, 403]);
    }

    expect((await pedir(jwt.OWNER, 'POST', `/api-tokens/${id}/revoke`)).status).toBe(200);
    expect((await pedir(token, 'GET', '/orders')).status).toBe(401);
  }, 60_000);

  it('desactivar a alguien lo saca en el siguiente request', async () => {
    const { accessToken, refreshToken } = await sesion('READER');
    expect((await pedir(accessToken, 'GET', '/orders')).status).toBe(200);
    expect((await pedir(jwt.OWNER, 'POST', '/users/lector/disable')).status).toBe(200);

    const fuera = await pedir(accessToken, 'GET', '/orders');
    expect([fuera.status, fuera.json.message]).toEqual([401, 'Tu cuenta está desactivada']);
    expect((await pedir(null, 'POST', '/auth/refresh', { refreshToken })).status).toBe(401);
    const login = await pedir(null, 'POST', '/auth/login', { email: USUARIOS.READER.email, password: CLAVE });
    expect(login.status).toBe(401);

    expect((await pedir(jwt.OWNER, 'POST', '/users/lector/enable')).status).toBe(200);
    expect((await pedir(accessToken, 'GET', '/orders')).status).toBe(200);
  });

  // Va último a propósito: mira lo que dejaron los de arriba.
  it('la actividad muestra quién hizo cada cambio, y nada de lo rechazado', async () => {
    const { status, json } = await pedir(jwt.OWNER, 'GET', '/activity');
    expect(status).toBe(200);
    const items = json.items as { actorName: string; actorRole: Rol; action: Accion; entityId: string | null }[];
    const de = (rol: Rol) => items.filter((i) => i.actorRole === rol).map((i) => i.action).sort();
    expect(de('OPERATOR')).toEqual([
      'orders.create',
      'orders.payment.create',
      'profile.update',
      'store.product.create',
      'store.product.update',
    ]);
    expect(items.find((i) => i.action === 'orders.payment.create')?.actorName).toBe('Olga');
    expect(de('READER')).toEqual([]);
    expect(de('OWNER')).toEqual(['tokens.manage', 'tokens.manage', 'users.manage', 'users.manage']);
  });
});
