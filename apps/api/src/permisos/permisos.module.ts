import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AutenticacionGuard } from './autenticacion.guard';

/** ⚠️ El orden importa: Nest corre los guards globales como están acá. */
@Module({
  providers: [{ provide: APP_GUARD, useClass: AutenticacionGuard }],
})
export class PermisosModule {}
