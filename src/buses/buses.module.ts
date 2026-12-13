import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { RoutesModule } from '../routes/routes.module.js';
import { UsersModule } from '../users/users.module.js';
import { BusesController } from './buses.controller.js';
import { BusesService } from './buses.service.js';

@Module({
  imports: [RoutesModule, UsersModule, AuthModule],
  controllers: [BusesController],
  providers: [BusesService],
  exports: [BusesService],
})
export class BusesModule {}
