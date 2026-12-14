import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DbModule } from '../db/db.module';
import { CommonModule } from '../common/common.module';
import { ConfigModule } from '../config/config.module';
import { AdminModule } from '../admin/admin.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { BookingsModule } from '../bookings/bookings.module';
import { WalletModule } from '../wallet/wallet.module';
import { CommissionService } from './commission.service';
import { PaymentsService } from './payments.service';
import { PayoutsService } from './payouts.service';
import {
  CustomerPaymentsController,
  PaymentWebhookController,
} from './customer-payments.controller';
import { WorkerWalletController } from './worker-wallet.controller';
import { AdminFinanceController } from './admin-finance.controller';

/**
 * Phase 5 — payments, wallet & commission.
 * The active PaymentProvider is Razorpay when credentials are configured,
 * otherwise the local/demo provider (so the flow is fully demoable).
 */
@Module({
  imports: [
    DbModule,
    AuthModule,
    CommonModule,
    ConfigModule,
    NotificationsModule,
    AdminModule,
    BookingsModule,
    WalletModule,
  ],
  controllers: [
    CustomerPaymentsController,
    PaymentWebhookController,
    WorkerWalletController,
    AdminFinanceController,
  ],
  providers: [CommissionService, PaymentsService, PayoutsService],
  exports: [PaymentsService, PayoutsService],
})
export class PaymentsModule {}
