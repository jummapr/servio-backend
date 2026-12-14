import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DbModule } from '../db/db.module';
import { ConfigModule } from '../config/config.module';
import { AdminModule } from '../admin/admin.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { WalletModule } from '../wallet/wallet.module';
import { BookingsService } from './bookings.service';
import {
  BookingFeePublicController,
  BookingsController,
} from './bookings.controller';

/**
 * The mandatory booking advance (₹149). Provides its own PaymentProvider
 * binding (same selection rule as PaymentsModule) so PaymentsModule can
 * depend on this module for webhook routing without a circular import.
 */
@Module({
  imports: [
    DbModule,
    AuthModule,
    ConfigModule,
    AdminModule,
    NotificationsModule,
    WalletModule,
  ],
  controllers: [BookingFeePublicController, BookingsController],
  providers: [BookingsService],
  exports: [BookingsService],
})
export class BookingsModule {}
