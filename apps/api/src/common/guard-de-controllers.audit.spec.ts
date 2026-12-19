import { GUARDS_METADATA } from '@nestjs/common/constants';
import { PUBLICA_KEY } from '../permisos/decoradores';
import { ProxyThrottlerGuard } from '../auth/throttler-proxy.guard';
import { rutasDelProyecto, type Ruta } from '../permisos/test/rutas-del-proyecto';

/**
 * AUDITORÍA: NINGUNA RUTA QUEDA ABIERTA A INTERNET POR DESCUIDO (2026-11-05,
 * reescrita el 2026-12-12).
 *
 * Hasta los roles, la sesión era opt-in: cada controller declaraba su guard y
 * uno nuevo nacía público. Ahora es al revés: `AutenticacionGuard` es global y
 * solo una ruta marcada `@Publica()` pasa sin sesión. Este test fija CUÁLES lo
 * están y que las que se abusan tengan tope de peticiones.
 *
 * Para abrir una ruta hay que tocar esta lista a mano, que es el punto: obliga a
 * decidirlo.
 */
const PUBLICOS: Record<string, { motivo: string; rutas: string[]; exigeTope: boolean }> = {
  HealthController: {
    motivo: 'Sonda de salud del despliegue: la llama Railway, no un usuario.',
    rutas: ['GET /health'],
    // No toca la base ni devuelve datos del negocio: un tope acá le estorbaría
    // al healthcheck, que es justo quien más la llama.
    exigeTope: false,
  },
  AuthController: {
    motivo: 'Login, refresh y recuperar contraseña: son la puerta, no pueden exigir sesión.',
    rutas: [
      'POST /auth/login',
      'POST /auth/refresh',
      'POST /auth/logout',
      'POST /auth/forgot-password',
      'POST /auth/reset-password',
    ],
    exigeTope: true,
  },
  StorePublicController: {
    motivo: 'Catálogo de la tienda: lo lee cualquier visitante.',
    rutas: [
      'GET /public/store/info',
      'GET /public/store/categories',
      'GET /public/store/banners',
      'GET /public/store/trabajos',
      'GET /public/store/coleccion',
      'GET /public/store/colecciones',
      'GET /public/store/coleccion/:slug',
      'GET /public/store/sale',
      'GET /public/store/products',
      'GET /public/store/products/:slug',
    ],
    exigeTope: true,
  },
  StoreRequestsPublicController: {
    motivo: 'Pedidos y solicitudes de la tienda: los manda un visitante sin cuenta.',
    rutas: [
      'POST /public/store/orders',
      'POST /public/store/custom-requests',
      'POST /public/store/uploads/custom-url',
    ],
    exigeTope: true,
  },
};

const RUTAS = rutasDelProyecto();
const nombre = (r: Ruta) => `${r.verbo} ${r.path}`;
const esPublica = (r: Ruta) =>
  Reflect.getMetadata(PUBLICA_KEY, r.handler) === true ||
  Reflect.getMetadata(PUBLICA_KEY, r.controller) === true;

describe('Ninguna ruta queda abierta por descuido', () => {
  // Si esto se cae, el análisis dejó de encontrar las rutas y todo lo de abajo
  // pasaría en verde sin mirar nada.
  it('el análisis encuentra las rutas del proyecto', () => {
    expect(RUTAS.length).toBeGreaterThan(140);
    expect(new Set(RUTAS.map((r) => r.clase)).size).toBeGreaterThan(25);
  });

  it('las rutas sin sesión son exactamente las declaradas acá', () => {
    const declaradas = Object.values(PUBLICOS).flatMap((p) => p.rutas);
    expect(RUTAS.filter(esPublica).map(nombre).sort()).toEqual([...declaradas].sort());
  });

  it('ver quién soy exige sesión', () => {
    const me = RUTAS.find((r) => nombre(r) === 'GET /auth/me');
    expect(me && esPublica(me)).toBe(false);
  });

  // ⚠️ Lo que de verdad se abusa en una ruta pública no es la falta de sesión
  // —no la puede tener— sino la falta de tope.
  it.each(
    Object.entries(PUBLICOS)
      .filter(([, v]) => v.exigeTope)
      .map(([clase]) => [clase]),
  )('%s es público, así que tiene rate limiting', (clase) => {
    const ruta = RUTAS.find((r) => r.clase === clase);
    expect(ruta).toBeDefined();
    expect(Reflect.getMetadata(GUARDS_METADATA, ruta!.controller)).toContain(ProxyThrottlerGuard);
  });
});
