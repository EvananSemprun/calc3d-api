import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AutenticacionGuard } from './autenticacion.guard';
import { PermisosGuard } from './permisos.guard';

/** ⚠️ El orden importa: Nest corre los guards globales como están acá. */
@Module({
  providers: [
    { provide: APP_GUARD, useClass: AutenticacionGuard },
    { provide: APP_GUARD, useClass: PermisosGuard },
  ],
})
export class PermisosModule {}
