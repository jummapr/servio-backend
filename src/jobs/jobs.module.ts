import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DbModule } from '../db/db.module';
import { CommonModule } from '../common/common.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { CatalogModule } from '../catalog/catalog.module';
import { RequestsModule } from '../requests/requests.module';
import { BookingsModule } from '../bookings/bookings.module';
import { CustomerJobsController } from './customer-jobs.controller';
import { WorkerJobsController } from './worker-jobs.controller';
import { AdminJobsController } from './admin-jobs.controller';
import { JobsService } from './jobs.service';
import { OtpService } from './otp.service';

@Module({
  imports: [
    DbModule,
    AuthModule,
    CommonModule,
    NotificationsModule,
    CatalogModule,
    RequestsModule,
    BookingsModule,
  ],
  controllers: [
    CustomerJobsController,
    WorkerJobsController,
    AdminJobsController,
  ],
  providers: [JobsService, OtpService],
  exports: [JobsService, OtpService],
})
export class JobsModule {}
