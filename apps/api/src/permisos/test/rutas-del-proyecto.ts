import 'reflect-metadata';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { RequestMethod, type Type } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';

/**
 * TODAS las rutas de la API, sacadas de la metadata de Nest y no de una lista a
 * mano: la ruta que se agregue mañana aparece acá sola. Es la base de las
 * auditorías de permisos. Solo lo usan los tests.
 */
export interface Ruta {
  controller: Type;
  clase: string;
  metodo: string;
  handler: (...args: unknown[]) => unknown;
  verbo: string;
  /** Con la barra inicial y sin el prefijo `/api`, p. ej. `/orders/:id`. */
  path: string;
}

const SRC = join(__dirname, '..', '..');

function archivosConController(dir: string, acc: string[] = []): string[] {
  for (const nombre of readdirSync(dir)) {
    const completo = join(dir, nombre);
    if (statSync(completo).isDirectory()) archivosConController(completo, acc);
    else if (
      nombre.endsWith('.ts') &&
      !nombre.includes('.spec.') &&
      /^@Controller\(/m.test(readFileSync(completo, 'utf8'))
    ) {
      acc.push(completo);
    }
  }
  return acc;
}

const unir = (...partes: string[]) =>
  '/' +
  partes
    .flatMap((p) => p.split('/'))
    .filter(Boolean)
    .join('/');

export function rutasDelProyecto(): Ruta[] {
  const clases = new Set<Type>();
  for (const archivo of archivosConController(SRC)) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const modulo = require(archivo) as Record<string, unknown>;
    for (const valor of Object.values(modulo)) {
      if (typeof valor !== 'function') continue;
      // `@Module` no pone PATH_METADATA; un controller sí, aunque sea '/'.
      if (Reflect.hasOwnMetadata(PATH_METADATA, valor)) clases.add(valor as Type);
    }
  }

  const rutas: Ruta[] = [];
  for (const controller of clases) {
    const base = Reflect.getMetadata(PATH_METADATA, controller) as string;
    for (const metodo of Object.getOwnPropertyNames(controller.prototype)) {
      const handler = controller.prototype[metodo] as Ruta['handler'];
      const verbo = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
      if (verbo === undefined) continue;
      const path = Reflect.getMetadata(PATH_METADATA, handler) as string;
      rutas.push({
        controller,
        clase: controller.name,
        metodo,
        handler,
        verbo: RequestMethod[verbo],
        path: unir(base, path),
      });
    }
  }
  return rutas;
}
