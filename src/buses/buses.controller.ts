import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Role } from '../common/enums/role.enum.js';
import type { JwtPayload } from '../common/interfaces/authenticated-request.interface.js';
import { BusesService } from './buses.service.js';
import { AssignDriverDto } from './dto/assign-driver.dto.js';
import { AssignTicketerDto } from './dto/assign-ticketer.dto.js';
import { CreateBusDto } from './dto/create-bus.dto.js';
import { TelemetryDevicesDto } from './dto/telemetry-devices.dto.js';

@ApiTags('buses')
@Controller('buses')
export class BusesController {
  constructor(private readonly buses: BusesService) {}

  @Public()
  @ApiQuery({ name: 'routeCode', required: false })
  @Get()
  findAll(@Query('routeCode') routeCode?: string) {
    return this.buses.findAll(routeCode);
  }

  @ApiBearerAuth()
  @Roles(Role.Driver, Role.Ticketer, Role.Admin)
  @Get('my-assigned')
  myAssigned(@CurrentUser() current: JwtPayload) {
    return this.buses.findAssignedToUser(current.sub, current.role);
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

  @ApiBearerAuth()
  @Roles(Role.Admin)
  @Patch(':id/ticketer')
  assignTicketer(@Param('id') id: string, @Body() dto: AssignTicketerDto) {
    return this.buses.assignTicketer(id, dto.ticketerId ?? null);
  }

  @ApiBearerAuth()
  @Roles(Role.Admin)
  @Patch(':id/telemetry-devices')
  assignTelemetryDevices(@Param('id') id: string, @Body() dto: TelemetryDevicesDto) {
    return this.buses.assignTelemetryDevices(id, dto);
  }
}
