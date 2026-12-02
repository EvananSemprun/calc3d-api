import { randomUUID } from 'node:crypto';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { AuthUser } from '../common/auth-user';
import { resolveGeneratorConfig, type GeneratorConfig } from './generator-config';

/** Lo que el generador exige en el `aud` del pase. */
export const GENERATOR_PASS_AUDIENCE = 'generador';
/** Segundos de vida del pase: lo justo para abrir la pestaña y canjearlo. */
export const GENERATOR_PASS_TTL_SECONDS = 60;

/**
 * Emite el PASE con el que el panel abre el generador 3D en otra pestaña.
 *
 * El panel no le manda su token al generador: un token del panel abre TODA la
 * API. El pase solo dice «esta persona tiene sesión», dura 60 s, se canjea una
 * vez (el generador recuerda el `jti`) y está firmado con otro secreto.
 */
@Injectable()
export class GeneratorPassService {
  private readonly generador: GeneratorConfig | null;

  constructor(
    config: ConfigService,
    private readonly jwt: JwtService,
  ) {
    // Se resuelve al construir: una configuración MALA tumba el arranque, que
    // es ruidoso y se arregla en un minuto. Una ausente no (ver `emitir`).
    this.generador = resolveGeneratorConfig(config);
  }

  async emitir(user: AuthUser): Promise<{ url: string }> {
    if (!this.generador) {
      throw new ServiceUnavailableException(
        'El generador 3D no está configurado en este servidor (faltan GENERATOR_URL y GENERATOR_PASS_SECRET).',
      );
    }
    // Solo lo que el generador necesita: ni correo, ni nombre, ni rol.
    const pase = await this.jwt.signAsync(
      { sub: user.userId, organizationId: user.organizationId },
      {
        secret: this.generador.secret,
        algorithm: 'HS256',
        expiresIn: GENERATOR_PASS_TTL_SECONDS,
        audience: GENERATOR_PASS_AUDIENCE,
        jwtid: randomUUID(),
      },
    );
    // En el FRAGMENTO, no en la query: el fragmento no viaja al servidor, así
    // que el pase no queda en logs de acceso ni en el `Referer`.
    return { url: `${this.generador.url}/entrar#pase=${pase}` };
  }
}
