import { SetMetadata } from '@nestjs/common';
import type { Accion } from '@calc3d/shared';

/**
 * CÓMO SE ANOTA UNA RUTA. Dos guards globales leen esto:
 *
 * - Sin `@Publica()` → exige sesión (o un token de API de solo lectura).
 * - Si escribe (no es GET) y no tiene `@Permiso(...)` → 403 para todos, Dueño
 *   incluido. Es a propósito: una ruta nueva no nace abierta.
 * - Un GET lo ven los tres roles, salvo `@SoloDueno()`.
 */
export const PUBLICA_KEY = 'calc3d:publica';
export const PERMISO_KEY = 'calc3d:permiso';
export const SOLO_DUENO_KEY = 'calc3d:solo-dueno';
export const SIN_TOKEN_KEY = 'calc3d:sin-token';
export const ENTIDAD_KEY = 'calc3d:entidad';

/** La ruta no exige sesión. La lista completa la fija `guard-de-controllers.audit.spec.ts`. */
export const Publica = () => SetMetadata(PUBLICA_KEY, true);

/** Qué acción del mapa (`PERMISOS`, en shared) hace falta para llamar esta ruta. */
export const Permiso = (accion: Accion) => SetMetadata(PERMISO_KEY, accion);

/** Ni siquiera se puede VER sin ser el Dueño: Usuarios, Accesos, Actividad. */
export const SoloDueno = () => SetMetadata(SOLO_DUENO_KEY, true);

/** No sirve con un token de API: habla de la persona que entró, y acá no hay. */
export const SinToken = () => SetMetadata(SIN_TOKEN_KEY, true);

/** Tipo de registro que toca el controller, para enlazarlo desde Actividad. */
export const Entidad = (tipo: TipoDeEntidad) => SetMetadata(ENTIDAD_KEY, tipo);
export type TipoDeEntidad = 'order' | 'sale' | 'client' | 'storeProduct' | 'storeRequest' | 'user' | 'apiToken';
