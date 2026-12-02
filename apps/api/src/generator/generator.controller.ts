import { Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, type AuthUser } from '../common/auth-user';
import { GeneratorPassService } from './generator-pass.service';

/** El pase para abrir el generador 3D desde el panel. Ver `GeneratorPassService`. */
@Controller('generator')
@UseGuards(JwtAuthGuard)
export class GeneratorController {
  constructor(private readonly pases: GeneratorPassService) {}

  /** Sin cuerpo: todo lo que el pase dice sale de la sesión, nada del cliente. */
  @Post('pass')
  @HttpCode(200)
  pase(@CurrentUser() user: AuthUser) {
    return this.pases.emitir(user);
  }
}
