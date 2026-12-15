import { Module } from '@nestjs/common';
import { MotorRutasService } from './motor-rutas.service.js';

@Module({
  providers: [MotorRutasService],
  exports: [MotorRutasService],
})
export class RutasModule {}
