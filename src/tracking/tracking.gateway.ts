import { Logger } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import {
  ConnectedSocket, MessageBody, OnGatewayConnection, OnGatewayDisconnect,
  SubscribeMessage, WebSocketGateway, WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { Public } from '../common/decorators/public.decorator.js';
import { RoutesService } from '../routes/routes.service.js';
import { BusPosition } from './bus-position.interface.js';
import { TrackingService } from './tracking.service.js';

// @Public and @SkipThrottle: the global HTTP guards read request headers,
// which socket messages don't have. Passengers also don't need an account.
@Public()
@SkipThrottle()
@WebSocketGateway({
  cors: { origin: ['http://localhost:3000', 'http://localhost:3001'] }, // change when deploying
})
export class TrackingGateway implements OnGatewayConnection, OnGatewayDisconnect {
  private readonly logger = new Logger(TrackingGateway.name);

  @WebSocketServer()
  server: Server;

  constructor(
    private readonly tracking: TrackingService,
    private readonly routes: RoutesService,
  ) {}

  handleConnection(client: Socket) {
    this.logger.log(`Client connected: ${client.id}`);
  }

  handleDisconnect(client: Socket) {
    this.logger.log(`Client disconnected: ${client.id}`);
  }

  // Client sends: { routeCode: '56' } and gets the current positions back as the reply
  @SubscribeMessage('subscribe')
  handleSubscribe(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { routeCode?: unknown },
  ) {
    // ValidationPipe doesn't run on sockets here, so we validate by hand
    const code = typeof body?.routeCode === 'string' ? body.routeCode.trim() : '';
    if (!code || !this.routes.findByCode(code)) {
      return { ok: false, error: 'Unknown route code' };
    }
    client.join(`route:${code}`);
    return { ok: true, positions: this.tracking.findAll(code) };
  }

  broadcast(position: BusPosition) {
    this.server?.to(`route:${position.routeCode}`).emit('bus:position', position);
  }
}