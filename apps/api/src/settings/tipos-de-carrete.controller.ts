import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import {
  TipoDeCarreteCreateSchema,
  TipoDeCarreteUpdateSchema,
  type TipoDeCarreteCreate,
  type TipoDeCarreteUpdate,
} from '@calc3d/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, type AuthUser } from '../common/auth-user';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { TiposDeCarreteService } from './tipos-de-carrete.service';

@UseGuards(JwtAuthGuard)
@Controller('settings/carretes')
export class TiposDeCarreteController {
  constructor(private readonly service: TiposDeCarreteService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.service.list(user.organizationId);
  }

  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(TipoDeCarreteCreateSchema)) dto: TipoDeCarreteCreate,
  ) {
    return this.service.create(user.organizationId, dto);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(TipoDeCarreteUpdateSchema)) dto: TipoDeCarreteUpdate,
  ) {
    return this.service.update(user.organizationId, id, dto);
  }

  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.remove(user.organizationId, id);
  }
}
