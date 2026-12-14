import { Module } from '@nestjs/common';
import { GraphModule } from '../graph/graph.module.js';
import { RoutesModule } from '../routes/routes.module.js';
import { MlEtaService } from './ml-eta.service.js';
import { MlController } from './ml.controller.js';
import { MlSidecarBridge } from './ml-sidecar.bridge.js';

@Module({
  imports: [RoutesModule, GraphModule],
  controllers: [MlController],
  providers: [MlEtaService, MlSidecarBridge],
  exports: [MlEtaService, MlSidecarBridge],
})
export class MlModule {}
