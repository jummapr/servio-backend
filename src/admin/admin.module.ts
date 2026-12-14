import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DbModule } from '../db/db.module';
import { AuditModule } from '../audit/audit.module';
import { RealtimeModule } from '../realtime/realtime.module';
import { AdminWorkersController } from './admin-workers.controller';
import { AdminWorkersService } from './admin-workers.service';
import { AdminOpsController } from './admin-ops.controller';
import { AdminOpsService } from './admin-ops.service';
import { AdminBroadcastController } from './admin-broadcast.controller';
import { BroadcastsService } from './broadcasts.service';
import { FlagGuardService } from './flag-guard.service';

@Module({
  imports: [DbModule, AuthModule, AuditModule, RealtimeModule],
  controllers: [
    AdminWorkersController,
    AdminOpsController,
    AdminBroadcastController,
  ],
  providers: [
    AdminWorkersService,
    AdminOpsService,
    BroadcastsService,
    FlagGuardService,
  ],
  exports: [AdminOpsService, FlagGuardService],
})
export class AdminModule {}
