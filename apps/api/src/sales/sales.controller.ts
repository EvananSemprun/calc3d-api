import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import {
  ConfirmoConciliacionQuerySchema,
  RangoQuerySchema,
  SaleCreateSchema,
  SaleUpdateSchema,
  type ConfirmoConciliacionQueryDto,
  type RangoQueryDto,
  type SaleCreateDto,
  type SaleUpdateDto,
} from '@calc3d/shared';
import { Entidad, Permiso } from '../permisos/decoradores';
import { CurrentUser, type AuthUser } from '../common/auth-user';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { SalesService } from './sales.service';

@Entidad('sale')
@Controller('sales')
export class SalesController {
  constructor(private readonly service: SalesService) {}

  /**
   * ⚠️ El rango va con DTO y pipe: `@Query('from') from?: string` dejaba
   * pasar un dia inventado, y `new Date('2026-02-30')` lo corre al 2 de marzo.
   * La lista salia mal filtrada SIN avisar. Ver `RangoQuerySchema`.
   */
  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(RangoQuerySchema)) q: RangoQueryDto,
  ) {
    return this.service.list(user.organizationId, q.from ?? undefined, q.to ?? undefined);
  }

  @Permiso('sales.create')
  @Post()
  create(@CurrentUser() user: AuthUser, @Body(new ZodValidationPipe(SaleCreateSchema)) dto: SaleCreateDto) {
    return this.service.create(user.organizationId, dto);
  }



  @Permiso('sales.update')
  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(SaleUpdateSchema)) dto: SaleUpdateDto,
  ) {
    return this.service.update(user.organizationId, id, dto);
  }

  @Permiso('sales.delete')
  @Delete(':id')
  remove(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query(new ZodValidationPipe(ConfirmoConciliacionQuerySchema)) q: ConfirmoConciliacionQueryDto,
  ) {
    return this.service.remove(user.organizationId, id, q.confirmoConciliacion);
  }
}
