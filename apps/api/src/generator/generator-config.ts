import type { ConfigService } from '@nestjs/config';
import { resolveJwtSecret } from '../auth/jwt-secret';

/** Lo que hace falta para emitir un pase del generador 3D. */
export interface GeneratorConfig {
  /** Dirección pública del generador, sin barra final. */
  url: string;
  /** Secreto con el que se firma el pase. El generador tiene el mismo. */
  secret: string;
}

/** El generador exige el mismo mínimo al verificar: con menos, no arranca. */
const MIN_SECRET_LENGTH = 32;

/**
 * Configuración del generador 3D, o `null` si no está configurado.
 *
 * `null` no es un error: como R2, es una pieza opcional y la API arranca igual
 * (el endpoint responde 503). Lo que SÍ es un error es configurarlo MAL:
 *
 * - **El secreto del pase tiene que ser distinto de `JWT_SECRET`**, en cualquier
 *   entorno. Con el mismo, un pase sería un token válido de esta API y el
 *   servicio del generador —que conoce el secreto del pase— podría firmar
 *   tokens del dueño. Separarlos es toda la razón de que exista este secreto.
 * - En producción, además, mínimo 32 caracteres (la regla de `jwt-secret.ts`).
 */
export function resolveGeneratorConfig(config: ConfigService): GeneratorConfig | null {
  const url = (config.get<string>('GENERATOR_URL') ?? '').trim().replace(/\/+$/, '');
  const secret = config.get<string>('GENERATOR_PASS_SECRET') ?? '';
  if (!url || !secret) return null;

  if (!/^https?:\/\//.test(url)) {
    throw new Error('GENERATOR_URL tiene que empezar con http:// o https:// (la dirección del generador 3D).');
  }
  if (secret === resolveJwtSecret(config)) {
    throw new Error(
      'GENERATOR_PASS_SECRET tiene que ser distinto de JWT_SECRET: con el mismo valor, ' +
        'un pase del generador serviría como token de la API. Genera otro (`openssl rand -hex 32`).',
    );
  }
  const isProduction = config.get<string>('NODE_ENV') === 'production';
  if (isProduction && secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `GENERATOR_PASS_SECRET es demasiado corto (${secret.length} caracteres). ` +
        `Usa al menos ${MIN_SECRET_LENGTH}, por ejemplo \`openssl rand -hex 32\`.`,
    );
  }
  return { url, secret };
}
