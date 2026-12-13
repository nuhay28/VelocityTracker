import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Role } from '../common/enums/role.enum.js';
import { CreateRouteDto } from './dto/create-route.dto.js';
import { ListRoutesQueryDto } from './dto/list-routes-query.dto.js';
import { SearchStopsQueryDto } from './dto/search-stops-query.dto.js';
import { RoutesService } from './routes.service.js';

@ApiTags('routes')
@Controller('routes')
export class RoutesController {
  constructor(private readonly routes: RoutesService) {}

  @Public() // passengers can browse routes without an account
  @Get()
  findAll(@Query() query: ListRoutesQueryDto) {
    return this.routes.findAll(query);
  }

  @Public()
  @Get('terminals')
  getTerminals() {
    return this.routes.getTerminals();
  }

  @Public()
  @Get('stops')
  searchStops(@Query() query: SearchStopsQueryDto) {
    return this.routes.searchStops(query);
  }

  @Public()
  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.routes.findOne(id);
  }

  @ApiBearerAuth()
  @Roles(Role.Admin)
  @Post()
  create(@Body() dto: CreateRouteDto) {
    return this.routes.create(dto);
  }
}
