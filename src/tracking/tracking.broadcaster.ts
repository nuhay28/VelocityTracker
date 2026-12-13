import { Injectable } from '@nestjs/common';
import type { Server } from 'socket.io';
import type { BusPosition } from './bus-position.interface.js';

@Injectable()
export class TrackingBroadcaster {
  private server?: Server;

  setServer(server: Server): void {
    this.server = server;
  }

  broadcastPosition(position: BusPosition): void {
    if (!this.server) return;
    this.server.to(`route:${position.routeCode}`).emit('bus:position', position);
    this.server.to('route:all').emit('bus:position', position);
  }

  emitToRoute(routeCode: string, event: string, payload: unknown): void {
    if (!this.server) return;
    this.server.to(`route:${routeCode}`).emit(event, payload);
    this.server.to('route:all').emit(event, payload);
  }

  emitToUser(userId: string | null | undefined, event: string, payload: unknown): void {
    if (!this.server || !userId) return;
    this.server.to(`user:${userId}`).emit(event, payload);
  }

  emitToAdmin(event: string, payload: unknown): void {
    if (!this.server) return;
    this.server.to('admin:fleet').emit(event, payload);
  }
}
