import { Body, Controller, Get, HttpCode, HttpStatus, Module, Param, Post } from '@nestjs/common';
import { ApiTokenCrearSchema, type ApiTokenCrearDto } from '@calc3d/shared';
import { CurrentUser, type AuthUser } from '../common/auth-user';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { Entidad, Permiso, SoloDueno } from '../permisos/decoradores';
import { ApiTokensService } from './api-tokens.service';

@SoloDueno()
@Entidad('apiToken')
@Controller('api-tokens')
export class ApiTokensController {
  constructor(private readonly service: ApiTokensService) {}

  @Get()
  listar(@CurrentUser() user: AuthUser) {
    return this.service.listar(user.organizationId);
  }

  /** La única respuesta que trae el token completo. */
  @Permiso('tokens.manage')
  @Post()
  crear(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(ApiTokenCrearSchema)) dto: ApiTokenCrearDto,
  ) {
    return this.service.crear(user, dto.name);
  }

  @Permiso('tokens.manage')
  @Post(':id/revoke')
  @HttpCode(HttpStatus.OK)
  revocar(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.revocar(user.organizationId, id);
  }
}

@Module({
  controllers: [ApiTokensController],
  providers: [ApiTokensService],
  exports: [ApiTokensService],
})
export class ApiTokensModule {}
