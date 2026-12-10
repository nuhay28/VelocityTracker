import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator.js';
import { NearestBusQueryDto } from './dto/nearest-bus-query.dto.js';
import { TrackingService } from './tracking.service.js';

@ApiTags('tracking')
@Controller('tracking')
export class TrackingController {
  constructor(private readonly tracking: TrackingService) {}

  @Public()
  @Get('buses')
  findAll(@Query('route') route?: string) {
    return this.tracking.findAll(route);
  }

  @Public()
  @Get('nearest')
  nearest(@Query() query: NearestBusQueryDto) {
    return this.tracking.findNearestBuses(query);
  }
}