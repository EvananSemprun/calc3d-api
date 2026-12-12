import {
  ACCIONES,
  ACCIONES_SIN_REGISTRO,
  ETIQUETA_ACCION,
  NOMBRE_ROL,
  PERMISOS,
  ROLES,
  puede,
  rolSeguro,
} from './permisos';
import {
  ActividadQuerySchema,
  ApiTokenCrearSchema,
  RoleSchema,
  UserCreateSchema,
  UserPasswordSchema,
  UserRoleUpdateSchema,
} from './schemas/api';

/**
 * EL MAPA DE PERMISOS. La API niega con él y el panel esconde con él, así que
 * las listas van clavadas a mano: cambiar lo que puede un rol tiene que obligar
 * a tocar este archivo.
 */
const DE_TODOS = ['calc.preview', 'profile.update'];
const DEL_OPERADOR = [
  ...DE_TODOS,
  'clients.create',
  'clients.update',
  'generator.open',
  'orders.create',
  'orders.payment.create',
  'orders.update',
  'sales.create',
  'store.product.create',
  'store.product.update',
  'store.requests.confirm',
].sort();

describe('PERMISOS: qué puede hacer cada rol', () => {
  it('el Lector solo puede editar su perfil y previsualizar un cálculo', () => {
    expect([...PERMISOS.READER].sort()).toEqual(DE_TODOS);
  });

  it('el Operador tiene exactamente las acciones de la tabla aprobada', () => {
    expect([...PERMISOS.OPERATOR].sort()).toEqual(DEL_OPERADOR);
  });

  it('el Dueño tiene todas las acciones', () => {
    expect(ACCIONES.filter((a) => !puede('OWNER', a))).toEqual([]);
  });

  it.each(['orders.delete', 'orders.cancel', 'cash.manage', 'rates.manage', 'users.manage'] as const)(
    '%s es del Dueño y de nadie más',
    (accion) => {
      expect(ROLES.filter((r) => puede(r, accion))).toEqual(['OWNER']);
    },
  );
});

describe('rolSeguro: ante la duda, el rol que menos puede', () => {
  it.each(['COLLABORATOR', 'owner', '', null, undefined, 7])('%p se trata como Lector', (valor) => {
    expect(rolSeguro(valor)).toBe('READER');
  });

  it.each(ROLES)('%s se respeta', (rol) => {
    expect(rolSeguro(rol)).toBe(rol);
  });
});

describe('Etiquetas', () => {
  it('cada acción sabe decir lo que no puedes hacer y lo que se hizo', () => {
    const sinTexto = ACCIONES.filter((a) => !ETIQUETA_ACCION[a]?.permiso || !ETIQUETA_ACCION[a]?.hecho);
    expect(sinTexto).toEqual([]);
  });

  it('los roles se nombran en español', () => {
    expect(NOMBRE_ROL).toEqual({ OWNER: 'Dueño', OPERATOR: 'Operador', READER: 'Lector' });
  });

  it('solo lo que no guarda nada queda fuera del registro', () => {
    expect([...ACCIONES_SIN_REGISTRO].sort()).toEqual(['calc.preview', 'generator.open']);
  });
});

describe('Contratos de usuarios, tokens y actividad', () => {
  const usuario = { name: 'Ana', email: 'ana@ejemplo.com', password: '12345678', role: 'OPERATOR' };

  it('acepta un usuario completo', () => {
    expect(UserCreateSchema.safeParse(usuario).success).toBe(true);
  });

  it('exige elegir el rol: no hay uno por defecto', () => {
    expect(UserCreateSchema.safeParse({ ...usuario, role: undefined }).success).toBe(false);
  });

  it('rechaza el rol viejo', () => {
    expect(RoleSchema.safeParse('COLLABORATOR').success).toBe(false);
    expect(UserRoleUpdateSchema.safeParse({ role: 'COLLABORATOR' }).success).toBe(false);
  });

  it('rechaza una contraseña de menos de 8 caracteres', () => {
    expect(UserCreateSchema.safeParse({ ...usuario, password: '1234567' }).success).toBe(false);
    expect(UserPasswordSchema.safeParse({ password: '1234567' }).success).toBe(false);
  });

  it('un token necesita un nombre de verdad', () => {
    expect(ApiTokenCrearSchema.safeParse({ name: '   ' }).success).toBe(false);
    expect(ApiTokenCrearSchema.safeParse({ name: 'x'.repeat(61) }).success).toBe(false);
    expect(ApiTokenCrearSchema.parse({ name: ' Reporte ' })).toEqual({ name: 'Reporte' });
  });

  it('el filtro de actividad no acepta un día inventado', () => {
    expect(ActividadQuerySchema.safeParse({ from: '2026-02-30' }).success).toBe(false);
    expect(ActividadQuerySchema.safeParse({ role: 'OPERATOR', from: '2026-02-28' }).success).toBe(true);
  });
});
