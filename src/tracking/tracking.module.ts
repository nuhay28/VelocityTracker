import { Module } from '@nestjs/common';
import { BusesModule } from '../buses/buses.module.js';
import { RoutesModule } from '../routes/routes.module.js';
import { SimulatorService } from './simulator.service.js';
import { TrackingController } from './tracking.controller.js';
import { TrackingGateway } from './tracking.gateway.js';
import { TrackingService } from './tracking.service.js';

@Module({
  imports: [RoutesModule, BusesModule],
  controllers: [TrackingController],
  providers: [TrackingService, TrackingGateway, SimulatorService],
  exports: [TrackingService], // so the assistant can use the nearest-bus logic
})
export class TrackingModule {}
