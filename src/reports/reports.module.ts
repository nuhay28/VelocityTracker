import { Module } from '@nestjs/common';
import { BusesModule } from '../buses/buses.module.js';
import { UploadsModule } from '../uploads/uploads.module.js';
import { ReportsController } from './reports.controller.js';
import { ReportsService } from './reports.service.js';

@Module({
  imports: [BusesModule, UploadsModule],
  controllers: [ReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
