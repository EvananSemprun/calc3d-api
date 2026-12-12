import { Controller, Get, Module, Query } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ActividadQuerySchema, type ActividadQueryDto } from '@calc3d/shared';
import { CurrentUser, type AuthUser } from '../common/auth-user';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { SoloDueno } from '../permisos/decoradores';
import { ActividadInterceptor } from './actividad.interceptor';
import { ActividadService } from './actividad.service';

@SoloDueno()
@Controller('activity')
export class ActividadController {
  constructor(private readonly service: ActividadService) {}

  @Get()
  listar(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(ActividadQuerySchema)) q: ActividadQueryDto,
  ) {
    return this.service.listar(user.organizationId, q);
  }
}

@Module({
  controllers: [ActividadController],
  providers: [ActividadService, { provide: APP_INTERCEPTOR, useClass: ActividadInterceptor }],
})
export class ActividadModule {}
