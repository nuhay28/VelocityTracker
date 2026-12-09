import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Role } from '../common/enums/role.enum.js';
import { BusesService } from './buses.service.js';
import { AssignDriverDto } from './dto/assign-driver.dto.js';
import { CreateBusDto } from './dto/create-bus.dto.js';

@ApiTags('buses')
@Controller('buses')
export class BusesController {
  constructor(private readonly buses: BusesService) {}

  @Public()
  @Get()
  findAll() {
    return this.buses.findAll();
  }

  @Public()
  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.buses.findOne(id);
  }

  @ApiBearerAuth()
  @Roles(Role.Admin)
  @Post()
  create(@Body() dto: CreateBusDto) {
    return this.buses.create(dto);
  }

  @ApiBearerAuth()
  @Roles(Role.Admin)
  @Patch(':id/driver')
  assignDriver(@Param('id') id: string, @Body() dto: AssignDriverDto) {
    return this.buses.assignDriver(id, dto.driverId);
  }
}