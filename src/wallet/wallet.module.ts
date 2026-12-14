import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { DbModule } from '../db/db.module';
import { AuthModule } from '../auth/auth.module';
import { ConfigModule } from '../config/config.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AdminModule } from '../admin/admin.module';
import { PAYMENT_PROVIDER } from '../payments/payment-provider.interface';
import { LocalPaymentProvider } from '../payments/providers/local.provider';
import { RazorpayProvider } from '../payments/providers/razorpay.provider';
import { LedgerService } from './ledger.service';
import { WalletService } from './wallet.service';
import { WalletLotsService } from './wallet-lots.service';
import { WalletTopupsService } from './wallet-topups.service';
import { WalletWithdrawalsService } from './wallet-withdrawals.service';
import { WalletController } from './wallet.controller';

/**
 * Wallet core shared by bookings, payments and the customer app.
 *
 * It owns the ledger, funding lots, top-ups and source refunds, and the single
 * PaymentProvider binding. PaymentsModule and BookingsModule import this module
 * instead of each binding their own provider (which previously forced
 * BookingsModule to duplicate PaymentsModule's factory).
 */
@Module({
  imports: [
    DbModule,
    AuthModule,
    ConfigModule,
    NotificationsModule,
    AdminModule,
  ],
  controllers: [WalletController],
  providers: [
    LedgerService,
    WalletService,
    WalletLotsService,
    WalletTopupsService,
    WalletWithdrawalsService,
    LocalPaymentProvider,
    RazorpayProvider,
    {
      provide: PAYMENT_PROVIDER,
      useFactory: (razorpay: RazorpayProvider) =>
        razorpay.isConfigured
          ? razorpay
          : (new LocalPaymentProvider() as unknown),
      inject: [RazorpayProvider],
    },
  ],
  exports: [
    LedgerService,
    WalletService,
    WalletLotsService,
    WalletTopupsService,
    WalletWithdrawalsService,
    PAYMENT_PROVIDER,
  ],
})
export class WalletModule {}
