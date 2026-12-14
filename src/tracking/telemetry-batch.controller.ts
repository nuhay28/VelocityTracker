import {
  Body,
  Controller,
  ForbiddenException,
  HttpCode,
  NotFoundException,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { BusesService } from '../buses/buses.service.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Role } from '../common/enums/role.enum.js';
import type { JwtPayload } from '../common/interfaces/authenticated-request.interface.js';
import type { BusPosition } from './bus-position.interface.js';
import { TelemetryBatchDto } from './dto/telemetry-batch.dto.js';
import { TelemetryService } from './telemetry.service.js';

@ApiTags('tracking')
@Controller('api/telemetry')
export class TelemetryBatchController {
  constructor(
    private readonly telemetry: TelemetryService,
    private readonly buses: BusesService,
  ) {}

  @ApiBearerAuth()
  @Roles(Role.Driver, Role.Ticketer, Role.Admin)
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  @HttpCode(200)
  @Post('batch')
  ingestBatch(@CurrentUser() user: JwtPayload, @Body() dto: TelemetryBatchDto) {
    const fleet = this.buses.findAll();
    let acceptedCount = 0;
    let latestPosition: BusPosition | null = null;

    const sortedPings = [...dto.pings].sort(
      (a, b) => Date.parse(a.recorded_at) - Date.parse(b.recorded_at),
    );
    const nowMs = Date.now();
    const validPings = sortedPings.filter((item) => {
      const ts = Date.parse(item.recorded_at);
      return Number.isFinite(ts) && ts <= nowMs + 60_000 && ts >= nowMs - 24 * 60 * 60 * 1000;
    });
    const assignedBus = fleet.find((b) => b.driverId === user.sub || b.ticketerId === user.sub);

    for (let i = 0; i < validPings.length; i++) {
      const item = validPings[i];
      const bus =
        (item.busId ? fleet.find((b) => b.id === item.busId) : undefined) ??
        (item.plate_number
          ? fleet.find((b) => b.plateNumber.toUpperCase() === item.plate_number?.toUpperCase())
          : undefined) ??
        assignedBus;

      if (!bus) {
        if (user.role !== Role.Admin && !assignedBus) {
          throw new ForbiddenException('No assigned fleet vehicle matches telemetry batch');
        }
        throw new NotFoundException('No matching fleet vehicle found for telemetry batch');
      }

      const eventMs = Date.parse(item.recorded_at);
      const isLast = i === validPings.length - 1;
      const effectiveMs = !isLast
        ? eventMs
        : Math.abs(Date.now() - eventMs) <= 30_000
          ? eventMs
          : Date.now();

      const result = this.telemetry.ingestCrewPing(
        user,
        {
          busId: bus.id,
          lat: item.lat,
          lng: item.lon,
          speedMps:
            item.speed_kmh !== undefined ? Number((item.speed_kmh / 3.6).toFixed(2)) : undefined,
          headingDeg: item.heading,
          accuracyMeters: item.accuracy_m,
          batteryPct: item.battery_pct,
          crowdLevel: item.crowd_level,
          backfill: !isLast,
          clientTimestamp: item.recorded_at,
          signalQuality: 'good',
        },
        effectiveMs,
      );

      if (result.accepted) {
        acceptedCount += 1;
        if (result.position) latestPosition = result.position;
      }
    }

    return {
      acceptedCount,
      totalCount: sortedPings.length,
      latestPosition,
    };
  }
}
