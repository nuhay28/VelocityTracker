import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Role } from '../common/enums/role.enum.js';
import { ComposeRouteDto } from './dto/compose-route.dto.js';
import { QuerySegmentsDto } from './dto/query-segments.dto.js';
import { GraphService } from './graph.service.js';

@ApiTags('graph')
@Controller()
export class GraphController {
  constructor(private readonly graph: GraphService) {}

  @Public()
  @Get('graph/stats')
  getStats() {
    return this.graph.getStats();
  }

  @Public()
  @Get('graph/segments')
  getSegments(@Query() query: QuerySegmentsDto) {
    return this.graph.querySegments(query);
  }

  @ApiBearerAuth()
  @Roles(Role.Admin)
  @Post('routes/compose')
  composeRoute(@Body() dto: ComposeRouteDto) {
    return this.graph.composeRoute(dto);
  }
}
