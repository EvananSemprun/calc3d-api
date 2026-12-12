/**
 * EL MAPA ÚNICO DE PERMISOS: qué puede hacer cada rol.
 *
 * Lo usan la API (para negar, en `PermisosGuard`) y el panel (para esconder
 * botones). Que sea uno solo es lo que impide que el panel muestre algo que el
 * servidor rechaza, o al revés.
 *
 * ⚠️ VER es libre para los tres roles y no tiene acción propia. Acá solo hay
 * acciones que escriben, más `activity.view`, que es del Dueño.
 *
 * Spec: `docs/superpowers/specs/2026-12-11-roles-permisos-tokens-actividad-design.md`.
 */
export const ROLES = ['OWNER', 'OPERATOR', 'READER'] as const;
export type Rol = (typeof ROLES)[number];

export const NOMBRE_ROL: Record<Rol, string> = {
  OWNER: 'Dueño',
  OPERATOR: 'Operador',
  READER: 'Lector',
};

export const ACCIONES = [
  // Encargos
  'orders.create',
  'orders.update',
  'orders.cancel',
  'orders.editClosed',
  'orders.delete',
  'orders.payment.create',
  'orders.payment.delete',
  'orders.settle',
  // Mostrador
  'sales.create',
  'sales.update',
  'sales.delete',
  // Contactos
  'clients.create',
  'clients.update',
  'clients.delete',
  // Tienda
  'store.product.create',
  'store.product.update',
  'store.product.pricePublished',
  'store.product.publish',
  'store.product.delete',
  'store.catalog.manage',
  'store.requests.confirm',
  'store.requests.discard',
  // Plata
  'cash.manage',
  'loans.manage',
  'goals.manage',
  'campaigns.manage',
  'purchases.manage',
  'expenses.manage',
  // Taller
  'filament.manage',
  'catalogs.manage',
  'production.manage',
  // Sistema
  'rates.manage',
  'settings.manage',
  'generator.open',
  'calc.preview',
  'profile.update',
  'users.manage',
  'tokens.manage',
  'activity.view',
] as const;
export type Accion = (typeof ACCIONES)[number];

const DE_TODOS: readonly Accion[] = ['calc.preview', 'profile.update'];

const DEL_OPERADOR: readonly Accion[] = [
  ...DE_TODOS,
  'orders.create',
  'orders.update',
  'orders.payment.create',
  'sales.create',
  'clients.create',
  'clients.update',
  'store.product.create',
  'store.product.update',
  'store.requests.confirm',
  'generator.open',
];

export const PERMISOS: Record<Rol, ReadonlySet<Accion>> = {
  // «Todas», no una lista: una acción nueva no puede dejar afuera al Dueño.
  OWNER: new Set(ACCIONES),
  OPERATOR: new Set(DEL_OPERADOR),
  READER: new Set(DE_TODOS),
};

export function puede(rol: Rol, accion: Accion): boolean {
  return PERMISOS[rol].has(accion);
}

/** Un rol que no se reconoce es un Lector, nunca un Dueño. */
export function rolSeguro(valor: unknown): Rol {
  return ROLES.find((r) => r === valor) ?? 'READER';
}

/**
 * Acciones que no guardan nada: no van al registro de actividad, que es de
 * CAMBIOS.
 */
export const ACCIONES_SIN_REGISTRO: ReadonlySet<Accion> = new Set<Accion>([
  'calc.preview',
  'generator.open',
]);

/**
 * Cada acción en palabras: `permiso` completa «Tu rol (Operador) no puede …» y
 * `hecho` es el renglón del registro de actividad.
 */
export const ETIQUETA_ACCION: Record<Accion, { permiso: string; hecho: string }> = {
  'orders.create': { permiso: 'crear encargos', hecho: 'Creó un encargo' },
  'orders.update': { permiso: 'editar encargos', hecho: 'Editó un encargo' },
  'orders.cancel': { permiso: 'cancelar encargos', hecho: 'Canceló un encargo' },
  'orders.editClosed': {
    permiso: 'editar encargos entregados o cancelados',
    hecho: 'Editó un encargo cerrado',
  },
  'orders.delete': { permiso: 'borrar encargos', hecho: 'Borró un encargo' },
  'orders.payment.create': { permiso: 'registrar abonos', hecho: 'Registró un abono' },
  'orders.payment.delete': { permiso: 'borrar abonos', hecho: 'Borró un abono' },
  'orders.settle': { permiso: 'cerrar encargos en bolívares', hecho: 'Cerró un encargo en bolívares' },
  'sales.create': { permiso: 'registrar ventas', hecho: 'Registró una venta' },
  'sales.update': { permiso: 'corregir ventas', hecho: 'Corrigió una venta' },
  'sales.delete': { permiso: 'borrar ventas', hecho: 'Borró una venta' },
  'clients.create': { permiso: 'crear contactos', hecho: 'Creó un contacto' },
  'clients.update': { permiso: 'editar contactos', hecho: 'Editó un contacto' },
  'clients.delete': { permiso: 'borrar contactos', hecho: 'Borró un contacto' },
  'store.product.create': { permiso: 'crear productos', hecho: 'Creó un producto' },
  'store.product.update': { permiso: 'editar productos', hecho: 'Editó un producto' },
  'store.product.pricePublished': {
    permiso: 'cambiar el precio de un producto publicado',
    hecho: 'Cambió el precio de un producto publicado',
  },
  'store.product.publish': {
    permiso: 'publicar u ocultar productos',
    hecho: 'Publicó u ocultó productos',
  },
  'store.product.delete': { permiso: 'borrar productos', hecho: 'Borró un producto' },
  'store.catalog.manage': {
    permiso: 'cambiar las categorías, los banners, las colecciones ni el orden de la tienda',
    hecho: 'Cambió la organización de la tienda',
  },
  'store.requests.confirm': {
    permiso: 'confirmar pedidos de la tienda',
    hecho: 'Confirmó un pedido de la tienda',
  },
  'store.requests.discard': {
    permiso: 'descartar pedidos de la tienda',
    hecho: 'Descartó un pedido de la tienda',
  },
  'cash.manage': { permiso: 'mover la Caja', hecho: 'Cambió algo en Caja' },
  'loans.manage': { permiso: 'tocar la Deuda', hecho: 'Cambió algo en Deuda' },
  'goals.manage': { permiso: 'cambiar las Metas', hecho: 'Cambió una meta' },
  'campaigns.manage': { permiso: 'cambiar la Publicidad', hecho: 'Cambió una campaña' },
  'purchases.manage': { permiso: 'cambiar las Compras', hecho: 'Cambió una compra' },
  'expenses.manage': { permiso: 'cambiar los Gastos', hecho: 'Cambió un gasto' },
  'filament.manage': {
    permiso: 'cambiar el conteo de filamento',
    hecho: 'Cambió el conteo de filamento',
  },
  'catalogs.manage': { permiso: 'cambiar los catálogos', hecho: 'Cambió un catálogo' },
  'production.manage': {
    permiso: 'cambiar las impresoras ni sus lecturas',
    hecho: 'Cambió una impresora o sus lecturas',
  },
  'rates.manage': { permiso: 'cambiar las tasas', hecho: 'Cambió una tasa' },
  'settings.manage': { permiso: 'cambiar la Configuración', hecho: 'Cambió la Configuración' },
  'generator.open': { permiso: 'abrir el Generador 3D', hecho: 'Abrió el Generador 3D' },
  'calc.preview': { permiso: 'usar la calculadora', hecho: 'Usó la calculadora' },
  'profile.update': { permiso: 'editar su perfil', hecho: 'Editó su perfil' },
  'users.manage': { permiso: 'gestionar usuarios', hecho: 'Cambió un usuario' },
  'tokens.manage': { permiso: 'gestionar tokens', hecho: 'Cambió un token de acceso' },
  'activity.view': { permiso: 'ver la actividad', hecho: 'Vio la actividad' },
};
