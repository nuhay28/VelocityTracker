import { Module } from '@nestjs/common';
import { TrackingModule } from '../tracking/tracking.module.js';
import { AiService } from './ai.service.js';
import { AssistantController } from './assistant.controller.js';
import { AssistantService } from './assistant.service.js';

@Module({
  imports: [TrackingModule],
  controllers: [AssistantController],
  providers: [AssistantService, AiService],
})
export class AssistantModule {}
