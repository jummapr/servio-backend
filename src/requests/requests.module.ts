import 'reflect-metadata';
import { Module, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ConfigModule } from '../config/config.module';
import { DbModule } from '../db/db.module';
import { CatalogModule } from '../catalog/catalog.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { RequestsController } from './requests.controller';
import { RequestsService } from './requests.service';
import { OffersService } from './offers.service';
import { WorkerOffersController } from './worker-offers.controller';
import { CANDIDATE_PROVIDER } from '../matching/candidate-provider.interface';
import { HaversineCandidateProvider } from '../matching/haversine-candidate-provider';
import { ConvexCandidateProvider } from '../matching/convex-candidate-provider';
import { SweeperService } from '../matching/sweeper.service';
import { AdminModule } from '../admin/admin.module';
import { BookingsModule } from '../bookings/bookings.module';

@Module({
  imports: [
    ConfigModule,
    DbModule,
    AuthModule,
    CatalogModule,
    NotificationsModule,
    AdminModule,
    BookingsModule,
  ],
  controllers: [RequestsController, WorkerOffersController],
  providers: [
    RequestsService,
    OffersService,
    SweeperService,
    HaversineCandidateProvider,
    { provide: CANDIDATE_PROVIDER, useClass: ConvexCandidateProvider },
  ],
  exports: [RequestsService, OffersService],
})
export class RequestsModule implements OnModuleInit, OnModuleDestroy {
  constructor(private readonly sweeper: SweeperService) {}

  onModuleInit(): void {
    this.sweeper.start();
  }

  onModuleDestroy(): void {
    this.sweeper.stop();
  }
}
