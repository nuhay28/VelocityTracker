import { Module } from '@nestjs/common';
import { MlModule } from '../ml/ml.module.js';
import { RoutesModule } from '../routes/routes.module.js';
import { TrackingModule } from '../tracking/tracking.module.js';
import { AiService } from './ai.service.js';
import { AssistantController } from './assistant.controller.js';
import { AssistantService } from './assistant.service.js';

@Module({
  imports: [TrackingModule, RoutesModule, MlModule],
  controllers: [AssistantController],
  providers: [AssistantService, AiService],
  exports: [AssistantService, AiService],
})
export class AssistantModule {}
