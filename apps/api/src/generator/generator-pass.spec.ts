/**
 * EL PASE PARA ABRIR EL GENERADOR 3D.
 *
 * El generador de archivos .3mf es un servicio aparte (repo privado
 * `calc3d-generador`). El panel no le manda su token: le pide a esta API un
 * PASE de 60 segundos y un solo uso, y el generador lo canjea por una sesión
 * propia. Lo que estos tests fijan es que ese pase:
 *
 *  1. solo lo obtiene quien tiene sesión,
 *  2. NO sirve como token de esta API, ni un token de esta API sirve como pase
 *     (por eso se firma con OTRO secreto), y
 *  3. viaja en el FRAGMENTO de la URL, que no llega a ningún servidor ni log.
 */
import { ServiceUnavailableException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import type { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { resolveJwtSecret } from '../auth/jwt-secret';
import type { AuthUser } from '../common/auth-user';
import { GeneratorController } from './generator.controller';
import { GeneratorPassService } from './generator-pass.service';
import { resolveGeneratorConfig } from './generator-config';

const SECRETO_DEL_PASE = 'p'.repeat(40);
const SECRETO_DEL_PANEL = 'j'.repeat(40);

const configDe = (env: Record<string, string | undefined>) =>
  ({ get: (clave: string, porDefecto?: string) => env[clave] ?? porDefecto }) as unknown as ConfigService;

const ENTORNO = {
  GENERATOR_URL: 'https://generador.example',
  GENERATOR_PASS_SECRET: SECRETO_DEL_PASE,
  JWT_SECRET: SECRETO_DEL_PANEL,
};

const usuario: AuthUser = {
  userId: 'usuario-1',
  email: 'dueno@example.com',
  name: 'Dueño',
  organizationId: 'org-1',
  role: 'OWNER', actorType: 'USER',
};

const jwt = new JwtService({});
const servicioCon = (env: Record<string, string | undefined> = ENTORNO) =>
  new GeneratorPassService(configDe(env), jwt);

const paseDe = (url: string) => new URLSearchParams(new URL(url).hash.slice(1)).get('pase') ?? '';

describe('POST /generator/pass', () => {
  it('exige sesión: el controller lleva JwtAuthGuard', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, GeneratorController) as unknown[];

    expect(guards).toContain(JwtAuthGuard);
  });

  it('el pase lleva el contrato que el generador verifica', async () => {
    const { url } = await servicioCon().emitir(usuario);

    const datos = jwt.verify(paseDe(url), { secret: SECRETO_DEL_PASE, algorithms: ['HS256'] });

    expect(datos).toMatchObject({ sub: 'usuario-1', organizationId: 'org-1', aud: 'generador' });
    expect(datos.exp - datos.iat).toBe(60);
    expect(typeof datos.jti).toBe('string');
    expect(datos.jti.length).toBeGreaterThanOrEqual(16);
  });

  it('el pase NO lleva datos personales', async () => {
    const { url } = await servicioCon().emitir(usuario);

    const datos = jwt.decode(paseDe(url)) as Record<string, unknown>;

    expect(Object.keys(datos).sort()).toEqual(['aud', 'exp', 'iat', 'jti', 'organizationId', 'sub']);
  });

  it('dos pases seguidos tienen jti distinto', async () => {
    const servicio = servicioCon();

    const uno = jwt.decode(paseDe((await servicio.emitir(usuario)).url)) as { jti: string };
    const otro = jwt.decode(paseDe((await servicio.emitir(usuario)).url)) as { jti: string };

    expect(uno.jti).not.toBe(otro.jti);
  });

  it('el pase NO sirve como token de la API', async () => {
    const { url } = await servicioCon().emitir(usuario);
    const secretoDeLaApi = resolveJwtSecret(configDe(ENTORNO));

    expect(() => jwt.verify(paseDe(url), { secret: secretoDeLaApi })).toThrow();
    // El hermano alcanzable: con SU secreto sí verifica.
    expect(() => jwt.verify(paseDe(url), { secret: SECRETO_DEL_PASE })).not.toThrow();
  });

  it('un token de la API NO sirve como pase', () => {
    const tokenDeAcceso = jwt.sign(
      { sub: 'usuario-1', email: 'dueno@example.com', organizationId: 'org-1', role: 'OWNER' },
      { secret: SECRETO_DEL_PANEL, expiresIn: '15m' },
    );

    expect(() => jwt.verify(tokenDeAcceso, { secret: SECRETO_DEL_PASE, audience: 'generador' })).toThrow();
  });

  it.each(['https://generador.example', 'https://generador.example/', 'https://generador.example///'])(
    'la URL no lleva doble barra (%s)',
    async (base) => {
      const { url } = await servicioCon({ ...ENTORNO, GENERATOR_URL: base }).emitir(usuario);

      expect(url.startsWith('https://generador.example/entrar#pase=')).toBe(true);
    },
  );

  it('el pase va en el fragmento, no en la query', async () => {
    const { url } = await servicioCon().emitir(usuario);

    const partes = new URL(url);

    expect(partes.search).toBe('');
    expect(partes.pathname).toBe('/entrar');
    expect(partes.hash.startsWith('#pase=')).toBe(true);
  });

  it.each([
    ['sin URL', { ...ENTORNO, GENERATOR_URL: undefined }],
    ['sin secreto', { ...ENTORNO, GENERATOR_PASS_SECRET: undefined }],
    ['con las dos vacías', { ...ENTORNO, GENERATOR_URL: '', GENERATOR_PASS_SECRET: '' }],
  ])('sin configurar (%s) responde 503 en español y la API arranca igual', async (_caso, env) => {
    const servicio = servicioCon(env);

    await expect(servicio.emitir(usuario)).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(servicio.emitir(usuario)).rejects.toThrow(/generador 3D no está configurado/i);
  });

  it('el controller devuelve lo que emite el servicio, para el usuario de la sesión', async () => {
    const servicio = servicioCon();
    const controller = new GeneratorController(servicio);

    const { url } = await controller.pase(usuario);

    expect(jwt.decode(paseDe(url))).toMatchObject({ sub: 'usuario-1', organizationId: 'org-1' });
  });
});

describe('configuración del generador', () => {
  const enProduccion = { ...ENTORNO, NODE_ENV: 'production' };

  it('bien configurada, se resuelve sin barra final', () => {
    expect(resolveGeneratorConfig(configDe({ ...enProduccion, GENERATOR_URL: 'https://g.example/' }))).toEqual({
      url: 'https://g.example',
      secret: SECRETO_DEL_PASE,
    });
  });

  it('sin configurar es null, no un error: la API tiene que arrancar igual', () => {
    expect(resolveGeneratorConfig(configDe({ NODE_ENV: 'production', JWT_SECRET: SECRETO_DEL_PANEL }))).toBeNull();
  });

  it('en producción, un secreto de 31 caracteres no arranca y uno de 32 sí', () => {
    expect(() => resolveGeneratorConfig(configDe({ ...enProduccion, GENERATOR_PASS_SECRET: 'x'.repeat(31) }))).toThrow(
      /GENERATOR_PASS_SECRET/,
    );
    expect(() =>
      resolveGeneratorConfig(configDe({ ...enProduccion, GENERATOR_PASS_SECRET: 'x'.repeat(32) })),
    ).not.toThrow();
  });

  it('en producción, el mismo secreto que JWT_SECRET no arranca', () => {
    expect(() =>
      resolveGeneratorConfig(configDe({ ...enProduccion, GENERATOR_PASS_SECRET: SECRETO_DEL_PANEL })),
    ).toThrow(/distinto de JWT_SECRET/);
  });

  it('el mismo secreto que JWT_SECRET tampoco se acepta fuera de producción', () => {
    // No es una regla de dureza sino de sentido: con el mismo secreto, un pase
    // SERÍA un token de la API. No hay entorno donde eso esté bien.
    expect(() =>
      resolveGeneratorConfig(configDe({ ...ENTORNO, GENERATOR_PASS_SECRET: SECRETO_DEL_PANEL })),
    ).toThrow(/distinto de JWT_SECRET/);
  });

  it('la URL tiene que ser http(s)', () => {
    expect(() => resolveGeneratorConfig(configDe({ ...enProduccion, GENERATOR_URL: 'generador.example' }))).toThrow(
      /GENERATOR_URL/,
    );
  });
});
