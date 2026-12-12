import { Permiso } from '../permisos/decoradores';
import { Body, Controller, Module, Post } from '@nestjs/common';
import { calculateQuote, CalcInputSchema, type CalcInput } from '@calc3d/shared';
import { ZodValidationPipe } from '../common/zod-validation.pipe';

@Controller('calc')
export class CalcController {
  /** Previsualiza el cálculo sin guardar nada. */
  @Permiso('calc.preview')
  @Post()
  preview(@Body(new ZodValidationPipe(CalcInputSchema)) input: CalcInput) {
    return calculateQuote(input);
  }
}

@Module({
  controllers: [CalcController],
})
export class CalcModule {}
