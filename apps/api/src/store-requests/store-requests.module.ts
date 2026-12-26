import { Body, Controller, Delete, Get, Module, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  StoreCustomRequestSchema,
  StoreCustomUploadUrlSchema,
  StoreOrderRequestSchema,
  StoreRequestStatusSchema,
  type StoreCustomRequestDto,
  type StoreCustomUploadUrlDto,
  type StoreOrderRequestDto,
} from '@calc3d/shared';
import { ProxyThrottlerGuard } from '../auth/throttler-proxy.guard';
import { CurrentUser, type AuthUser } from '../common/auth-user';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { Entidad, Permiso, Publica } from '../permisos/decoradores';
import { StoreRequestsService } from './store-requests.service';

/**
 * ESCRITURA pública: la única del sistema que responde sin sesión.
 *
 * El límite es mucho más duro que el del catálogo (120/min de solo lectura):
 * un pedido es un acto humano, no una ráfaga. 5 por minuto y por IP real deja
 * pasar a cualquier cliente de verdad —incluso si se equivoca y reintenta— y
 * corta el llenado automático de la bandeja.
 */
@Publica()
@Controller('public/store')
@UseGuards(ProxyThrottlerGuard)
@Throttle({ default: { limit: 5, ttl: 60_000 } })
export class StoreRequestsPublicController {
  constructor(private readonly service: StoreRequestsService) {}

  @Post('orders')
  submitOrder(@Body(new ZodValidationPipe(StoreOrderRequestSchema)) dto: StoreOrderRequestDto) {
    return this.service.submitOrder(dto);
  }

  @Post('custom-requests')
  submitCustom(
    @Body(new ZodValidationPipe(StoreCustomRequestSchema)) dto: StoreCustomRequestDto,
  ) {
    return this.service.submitCustom(dto);
  }

  /** Paso 1 de la foto de personalización: URL firmada para subir directo a R2.
   *  Hereda el rate-limit estricto del controller (5/min por IP real). */
  @Post('uploads/custom-url')
  createCustomUploadUrl(
    @Body(new ZodValidationPipe(StoreCustomUploadUrlSchema)) dto: StoreCustomUploadUrlDto,
  ) {
    return this.service.createCustomUploadUrl(dto);
  }
}

/** Bandeja en el panel. Todo acá exige sesión y va scopeado por organización. */
@Entidad('storeRequest')
@Controller('store/requests')
export class StoreRequestsController {
  constructor(private readonly service: StoreRequestsService) {}

  // Las rutas literales van ANTES de ':id' para que no las capture como un id.
  @Get('pending-count')
  pendingCount(@CurrentUser() user: AuthUser) {
    return this.service.pendingCount(user.organizationId);
  }

  @Get()
  list(@CurrentUser() user: AuthUser, @Query('status') status?: string) {
    const parsed = StoreRequestStatusSchema.safeParse(status);
    return this.service.list(user.organizationId, parsed.success ? parsed.data : undefined);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.get(user.organizationId, id);
  }

  @Permiso('store.requests.confirm')
  @Post(':id/confirm')
  confirm(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.confirm(user.organizationId, id);
  }

  @Permiso('store.requests.discard')
  @Post(':id/discard')
  discard(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.discard(user.organizationId, id);
  }

  @Permiso('store.requests.discard')
  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.remove(user.organizationId, id);
  }
}

@Module({
  controllers: [StoreRequestsPublicController, StoreRequestsController],
  providers: [StoreRequestsService],
})
export class StoreRequestsModule {}
