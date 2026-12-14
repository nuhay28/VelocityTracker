import { MiddlewareConsumer, Module, NestModule, RequestMethod } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { RequestIdMiddleware } from './common/middleware/request-id.middleware.js';
import { PersistenceModule } from './common/persistence/persistence.module.js';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard.js';
import { RolesGuard } from './common/guards/roles.guard.js';
import { UsersModule } from './users/users.module.js';
import { AuthModule } from './auth/auth.module.js';
import { RoutesModule } from './routes/routes.module.js';
import { BusesModule } from './buses/buses.module.js';
import { GraphModule } from './graph/graph.module.js';
import { MlModule } from './ml/ml.module.js';
import { TrackingModule } from './tracking/tracking.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { AssistantModule } from './assistant/assistant.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 30 }]), // 30 requests/min per IP
    PersistenceModule,
    UsersModule,
    AuthModule,
    RoutesModule,
    GraphModule,
    MlModule,
    BusesModule,
    TrackingModule,
    ReportsModule,
    AssistantModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_GUARD, useClass: ThrottlerGuard }, // 1. rate limit
    { provide: APP_GUARD, useClass: JwtAuthGuard },   // 2. authenticate
    { provide: APP_GUARD, useClass: RolesGuard },     // 3. check role
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(RequestIdMiddleware)
      .forRoutes({ path: '*path', method: RequestMethod.ALL });
  }
}
