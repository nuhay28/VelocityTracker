import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Role } from '../common/enums/role.enum.js';
import { PredictEtaQueryDto } from './dto/predict-eta-query.dto.js';
import { MlEtaService } from './ml-eta.service.js';

@ApiTags('ml')
@Controller('ml')
export class MlController {
  constructor(private readonly ml: MlEtaService) {}

  @Public()
  @Get('status')
  getStatus() {
    return this.ml.getStatus();
  }

  @Public()
  @Get('heatmap/:segmentId')
  getHeatmap(@Param('segmentId') segmentId: string) {
    return this.ml.getSegmentHeatmap(segmentId);
  }

  @Public()
  @Get('predict-route-eta')
  predictRouteEta(@Query() query: PredictEtaQueryDto) {
    return this.ml.predictRouteEtaLive(query);
  }

  @Public()
  @HttpCode(200)
  @Post('predict-route-eta')
  predictRouteEtaPost(@Body() body: PredictEtaQueryDto) {
    return this.ml.predictRouteEtaLive(body);
  }

  @ApiBearerAuth()
  @Roles(Role.Admin)
  @HttpCode(200)
  @Post('retrain')
  retrain() {
    const run = this.ml.trainModel();
    return {
      run,
      ...this.ml.getStatus(),
    };
  }

  @ApiBearerAuth()
  @Roles(Role.Admin)
  @HttpCode(200)
  @Post('replay-week')
  replayWeek() {
    return this.ml.replayTrainingWeek(7);
  }
}
