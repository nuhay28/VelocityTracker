import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { SkipThrottle } from '@nestjs/throttler';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { plainToInstance } from 'class-transformer';
import { isUUID, validate } from 'class-validator';
import type { Server, Socket } from 'socket.io';
import { BusesService } from '../buses/buses.service.js';
import { Public } from '../common/decorators/public.decorator.js';
import { Role } from '../common/enums/role.enum.js';
import type { JwtPayload } from '../common/interfaces/authenticated-request.interface.js';
import { isCorsOriginAllowed } from '../common/utils/cors.util.js';
import { RoutesService } from '../routes/routes.service.js';
import type { BusPosition } from './bus-position.interface.js';
import { CrewHeartbeatDto } from './dto/crew-heartbeat.dto.js';
import { CrewTakeoverDto } from './dto/crew-takeover.dto.js';
import { TelemetryPingDto } from './dto/telemetry-ping.dto.js';
import { TelemetryService } from './telemetry.service.js';
import { TrackingBroadcaster } from './tracking.broadcaster.js';
import { TrackingService } from './tracking.service.js';

interface AuthenticatedSocket extends Socket {
  data: {
    user?: JwtPayload;
  };
}

// @Public and @SkipThrottle: global HTTP guards read HTTP request headers.
// Passenger subscribe is open; crew & admin socket events verify JWT explicitly.
@Public()
@SkipThrottle()
@WebSocketGateway({
  cors: {
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
      callback(null, isCorsOriginAllowed(origin, process.env.CORS_ORIGIN));
    },
    credentials: true,
  },
})
export class TrackingGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  private readonly logger = new Logger(TrackingGateway.name);

  @WebSocketServer()
  server: Server;

  constructor(
    private readonly jwt: JwtService,
    private readonly routes: RoutesService,
    private readonly buses: BusesService,
    private readonly tracking: TrackingService,
    private readonly telemetry: TelemetryService,
    private readonly broadcaster: TrackingBroadcaster,
  ) {}

  afterInit(server: Server): void {
    this.broadcaster.setServer(server);
  }

  async handleConnection(client: AuthenticatedSocket): Promise<void> {
    const authToken =
      typeof client.handshake.auth?.token === 'string'
        ? client.handshake.auth.token
        : undefined;
    const headerAuth = client.handshake.headers?.authorization;
    const bearerToken =
      typeof headerAuth === 'string' && headerAuth.startsWith('Bearer ')
        ? headerAuth.slice(7).trim()
        : undefined;
    const token = authToken || bearerToken;

    if (token) {
      try {
        const payload = await this.jwt.verifyAsync<JwtPayload>(token);
        client.data.user = payload;
        await client.join(`user:${payload.sub}`);
      } catch {
        // Keep public connection alive for passenger subscriptions without crew auth
      }
    }
    this.logger.log(`Client connected: ${client.id}`);
  }

  handleDisconnect(client: AuthenticatedSocket): void {
    this.logger.log(`Client disconnected: ${client.id}`);
  }

  @SubscribeMessage('subscribe')
  async handleSubscribe(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() body: { routeCode?: unknown },
  ) {
    const code = typeof body?.routeCode === 'string' ? body.routeCode.trim() : '';
    if (!code) {
      return { ok: false, error: 'Unknown route code' };
    }

    if (code.toLowerCase() === 'all') {
      await client.join('route:all');
      return { ok: true, positions: this.tracking.findAll() };
    }

    const route = this.routes.findByCode(code);
    if (!route) {
      return { ok: false, error: 'Unknown route code' };
    }
    await client.join(`route:${route.code}`);
    return { ok: true, positions: this.tracking.findAll(route.code) };
  }

  @SubscribeMessage('crew:register')
  async handleCrewRegister(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() body: { busId?: unknown },
  ) {
    const user = client.data.user;
    if (!user) return { ok: false, error: 'Unauthorized' };
    const busId = typeof body?.busId === 'string' ? body.busId : '';
    if (!isUUID(busId)) return { ok: false, error: 'Invalid busId' };

    try {
      const bus = this.buses.findOne(busId);
      if (
        user.role !== Role.Admin &&
        bus.driverId !== user.sub &&
        bus.ticketerId !== user.sub
      ) {
        return { ok: false, error: 'Forbidden: not assigned to this bus' };
      }
      await client.join(`bus-crew:${bus.id}`);
      const session = this.telemetry.getOrCreateSession(bus.id);
      return {
        ok: true,
        busId: bus.id,
        activeSource: session.activeSource,
        lockMode: session.lockMode,
      };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Unable to register crew socket',
      };
    }
  }

  @SubscribeMessage('crew:ping')
  async handleCrewPing(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() body: Record<string, unknown>,
  ) {
    const user = client.data.user;
    if (!user) return { ok: false, error: 'Unauthorized' };
    const dto = await this.validatePayload(TelemetryPingDto, body);
    if ('error' in dto) return { ok: false, error: dto.error };

    try {
      const result = this.telemetry.ingestCrewPing(user, dto.value);
      return { ok: true, ...result };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Crew ping failed',
      };
    }
  }

  @SubscribeMessage('crew:heartbeat')
  async handleCrewHeartbeat(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() body: Record<string, unknown>,
  ) {
    const user = client.data.user;
    if (!user) return { ok: false, error: 'Unauthorized' };
    const dto = await this.validatePayload(CrewHeartbeatDto, body);
    if ('error' in dto) return { ok: false, error: dto.error };

    try {
      return this.telemetry.ingestHeartbeat(user, dto.value);
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Crew heartbeat failed',
      };
    }
  }

  @SubscribeMessage('crew:takeover')
  async handleCrewTakeover(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() body: Record<string, unknown>,
  ) {
    const user = client.data.user;
    if (!user) return { ok: false, error: 'Unauthorized' };
    const dto = await this.validatePayload(CrewTakeoverDto, body);
    if ('error' in dto) return { ok: false, error: dto.error };

    try {
      return this.telemetry.takeover(user, dto.value);
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Takeover failed',
      };
    }
  }

  @SubscribeMessage('admin:subscribe-fleet')
  async handleAdminSubscribeFleet(@ConnectedSocket() client: AuthenticatedSocket) {
    const user = client.data.user;
    if (!user || user.role !== Role.Admin) {
      return { ok: false, error: 'Forbidden: admin role required' };
    }
    await client.join('admin:fleet');
    return {
      ok: true,
      snapshot: this.telemetry.getFleetHealthSnapshot(),
      alerts: this.telemetry.getRecentAlerts(),
    };
  }

  broadcast(position: BusPosition): void {
    this.broadcaster.broadcastPosition(position);
  }

  private async validatePayload<T extends object>(
    cls: new () => T,
    raw: Record<string, unknown>,
  ): Promise<{ value: T } | { error: string }> {
    const instance = plainToInstance(cls, raw ?? {});
    const errors = await validate(instance, { whitelist: true, forbidNonWhitelisted: true });
    if (errors.length > 0) {
      const msg = errors
        .flatMap((e) => Object.values(e.constraints ?? {}))
        .join('; ');
      return { error: msg || 'Validation failed' };
    }
    return { value: instance };
  }
}
