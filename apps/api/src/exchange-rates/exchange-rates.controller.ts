import { Body, Controller, Delete, Get, Param, Post, Put } from '@nestjs/common';
import { ExchangeRateSetSchema, type ExchangeRateSetDto } from '@calc3d/shared';
import { Permiso } from '../permisos/decoradores';
import { CurrentUser, type AuthUser } from '../common/auth-user';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ExchangeRatesService } from './exchange-rates.service';

@Controller('exchange-rates')
export class ExchangeRatesController {
  constructor(private readonly service: ExchangeRatesService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.service.list(user.organizationId);
  }

  @Permiso('rates.manage')
  @Put()
  setManual(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(ExchangeRateSetSchema)) dto: ExchangeRateSetDto,
  ) {
    return this.service.setManual(user.organizationId, dto);
  }

  @Permiso('rates.manage')
  @Delete(':label')
  remove(@CurrentUser() user: AuthUser, @Param('label') label: string) {
    return this.service.remove(user.organizationId, decodeURIComponent(label));
  }

  @Permiso('rates.manage')
  @Post('refresh')
  refresh(@CurrentUser() user: AuthUser) {
    return this.service.refresh(user.organizationId);
  }
}
