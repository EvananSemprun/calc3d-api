import { Module } from '@nestjs/common';
import { FilamentController } from './filament.controller';
import { ConsumoService } from './consumo.service';
import { FilamentService } from './filament.service';

@Module({
  controllers: [FilamentController],
  providers: [FilamentService, ConsumoService],
  exports: [FilamentService, ConsumoService],
})
export class FilamentModule {}
