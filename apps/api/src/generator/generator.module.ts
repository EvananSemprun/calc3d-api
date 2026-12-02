import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { GeneratorController } from './generator.controller';
import { GeneratorPassService } from './generator-pass.service';

@Module({
  // Un JwtModule PROPIO y sin secreto por defecto: el pase se firma con el suyo,
  // pasado en cada llamada. Reusar el de AuthModule heredaría `JWT_SECRET`, y un
  // olvido al firmar produciría un token de la API en vez de un pase.
  imports: [JwtModule.register({})],
  controllers: [GeneratorController],
  providers: [GeneratorPassService],
})
export class GeneratorModule {}
