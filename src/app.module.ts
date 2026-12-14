import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ConfigModule } from './config/config.module';
import { DbModule } from './db/db.module';
import { ConvexModule } from './convex/convex.module';
import { HealthModule } from './health/health.module';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { AddressesModule } from './addresses/addresses.module';
import { StorageModule } from './storage/storage.module';
import { AuditModule } from './audit/audit.module';
import { CatalogModule } from './catalog/catalog.module';
import { WorkersModule } from './workers/workers.module';
import { NotificationsModule } from './notifications/notifications.module';
import { BookingsModule } from './bookings/bookings.module';
import { RequestsModule } from './requests/requests.module';
import { AdminModule } from './admin/admin.module';
import { JobsModule } from './jobs/jobs.module';
import { PaymentsModule } from './payments/payments.module';
import { WalletModule } from './wallet/wallet.module';
import { RealtimeModule } from './realtime/realtime.module';
import { SearchModule } from './search/search.module';
import { OffersModule } from './offers/offers.module';

@Module({
  imports: [
    ConfigModule,
    DbModule,
    ConvexModule,
    HealthModule,
    AuthModule,
    UsersModule,
    AddressesModule,
    StorageModule,
    AuditModule,
    CatalogModule,
    WorkersModule,
    NotificationsModule,
    BookingsModule,
    RequestsModule,
    AdminModule,
    JobsModule,
    PaymentsModule,
    WalletModule,
    RealtimeModule,
    SearchModule,
    OffersModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
