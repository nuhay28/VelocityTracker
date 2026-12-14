import { Module } from '@nestjs/common';
import { BusesModule } from '../buses/buses.module.js';
import { GraphModule } from '../graph/graph.module.js';
import { MlModule } from '../ml/ml.module.js';
import { RoutesModule } from '../routes/routes.module.js';
import { HardwareAuthGuard } from './guards/hardware-auth.guard.js';
import { PlannerService } from './planner.service.js';
import { SimulatorService } from './simulator.service.js';
import { TelemetryBatchController } from './telemetry-batch.controller.js';
import { TelemetryService } from './telemetry.service.js';
import { TrackingBroadcaster } from './tracking.broadcaster.js';
import { TrackingController } from './tracking.controller.js';
import { TrackingGateway } from './tracking.gateway.js';
import { TrackingService } from './tracking.service.js';
import { WatchdogService } from './watchdog.service.js';

@Module({
  imports: [RoutesModule, BusesModule, GraphModule, MlModule],
  controllers: [TrackingController, TelemetryBatchController],
  providers: [
    TrackingBroadcaster,
    TrackingService,
    TelemetryService,
    WatchdogService,
    PlannerService,
    SimulatorService,
    HardwareAuthGuard,
    TrackingGateway,
  ],
  exports: [TrackingService, TelemetryService, PlannerService],
})
export class TrackingModule {}
