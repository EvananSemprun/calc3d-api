import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ApiTokensModule } from '../api-tokens/api-tokens.module';
import { AutenticacionGuard } from './autenticacion.guard';
import { PermisosGuard } from './permisos.guard';

/** ⚠️ El orden importa: Nest corre los guards globales como están acá. */
@Module({
  imports: [ApiTokensModule],
  providers: [
    { provide: APP_GUARD, useClass: AutenticacionGuard },
    { provide: APP_GUARD, useClass: PermisosGuard },
  ],
})
export class PermisosModule {}
