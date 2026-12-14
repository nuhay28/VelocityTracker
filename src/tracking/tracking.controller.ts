import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Role } from '../common/enums/role.enum.js';
import type { JwtPayload } from '../common/interfaces/authenticated-request.interface.js';
import { BleChallengeDto, BlePairDto } from './dto/ble-pair.dto.js';
import { CrewHeartbeatDto } from './dto/crew-heartbeat.dto.js';
import { CrewTakeoverDto } from './dto/crew-takeover.dto.js';
import { HardwarePingDto } from './dto/hardware-ping.dto.js';
import { NearestBusQueryDto } from './dto/nearest-bus-query.dto.js';
import { TelemetryPingDto } from './dto/telemetry-ping.dto.js';
import { TripPlanQueryDto } from './dto/trip-plan-query.dto.js';
import { HardwareAuthGuard } from './guards/hardware-auth.guard.js';
import { PlannerService } from './planner.service.js';
import { TelemetryService } from './telemetry.service.js';
import { TrackingService } from './tracking.service.js';

@ApiTags('tracking')
@Controller('tracking')
export class TrackingController {
  constructor(
    private readonly tracking: TrackingService,
    private readonly telemetry: TelemetryService,
    private readonly planner: PlannerService,
  ) {}

  @Public()
  @Get('buses')
  findAll(@Query('route') route?: string) {
    return this.tracking.findAll(route);
  }

  @Public()
  @Get('nearest')
  nearest(@Query() query: NearestBusQueryDto) {
    return this.tracking.findNearestBusesLive(query);
  }

  @Public()
  @Get('plan')
  plan(@Query() query: TripPlanQueryDto) {
    return this.planner.planTrip(query);
  }

  @Public()
  @Get('gtfs-rt/vehicle-positions')
  gtfsRtVehiclePositions() {
    return this.tracking.getGtfsRtVehiclePositions();
  }

  @ApiBearerAuth()
  @Roles(Role.Driver, Role.Ticketer, Role.Admin)
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  @HttpCode(200)
  @Post('telemetry/ping')
  crewPing(@CurrentUser() user: JwtPayload, @Body() dto: TelemetryPingDto) {
    return this.telemetry.ingestCrewPing(user, dto);
  }

  @Public()
  @UseGuards(HardwareAuthGuard)
  @ApiHeader({
    name: 'X-Device-Signature',
    description: 'HMAC-SHA256 device signature or device secret token',
    required: true,
  })
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  @HttpCode(200)
  @Post('hardware/ping')
  hardwarePing(@Body() dto: HardwarePingDto) {
    return this.telemetry.ingestHardwarePing(dto);
  }

  @ApiBearerAuth()
  @Roles(Role.Driver, Role.Ticketer, Role.Admin)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @HttpCode(200)
  @Post('crew/heartbeat')
  heartbeat(@CurrentUser() user: JwtPayload, @Body() dto: CrewHeartbeatDto) {
    return this.telemetry.ingestHeartbeat(user, dto);
  }

  @ApiBearerAuth()
  @Roles(Role.Driver, Role.Ticketer, Role.Admin)
  @HttpCode(200)
  @Post('crew/handover')
  handover(@CurrentUser() user: JwtPayload, @Body() dto: CrewTakeoverDto) {
    return this.telemetry.handover(user, dto);
  }

  @ApiBearerAuth()
  @Roles(Role.Ticketer, Role.Driver, Role.Admin)
  @HttpCode(200)
  @Post('crew/takeover')
  takeover(@CurrentUser() user: JwtPayload, @Body() dto: CrewTakeoverDto) {
    return this.telemetry.takeover(user, dto);
  }

  @ApiBearerAuth()
  @Roles(Role.Driver, Role.Ticketer, Role.Admin)
  @HttpCode(200)
  @Post('ble/challenge')
  bleChallenge(@CurrentUser() user: JwtPayload, @Body() dto: BleChallengeDto) {
    return this.telemetry.createBleChallenge(dto.busId, user);
  }

  @ApiBearerAuth()
  @Roles(Role.Driver, Role.Ticketer, Role.Admin)
  @HttpCode(200)
  @Post('ble/pair')
  blePair(@CurrentUser() user: JwtPayload, @Body() dto: BlePairDto) {
    return this.telemetry.pairBle(dto, user);
  }

  @ApiBearerAuth()
  @Roles(Role.Admin)
  @Get('admin/fleet-health')
  fleetHealth() {
    return {
      ...this.telemetry.getFleetHealthSnapshot(),
      alerts: this.telemetry.getRecentAlerts(),
    };
  }
}
