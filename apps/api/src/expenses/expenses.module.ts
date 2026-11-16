import { Module } from '@nestjs/common';
import { ExpensesController } from './expenses.controller';
import { ExpensesService } from './expenses.service';
import { ResultadoDeOperacionService } from './resultado-de-operacion.service';
import { FilamentModule } from '../filament/filament.module';

@Module({
  imports: [FilamentModule],
  controllers: [ExpensesController],
  providers: [ExpensesService, ResultadoDeOperacionService],
  // Lo usa `PurchaseInvoicesService` al recibir una compra: el precio del rollo
  // tiene que salir de la MISMA regla. Recalcularlo aparte daría dos verdades
  // el día que la regla cambie.
  exports: [ExpensesService, ResultadoDeOperacionService],
})
export class ExpensesModule {}
