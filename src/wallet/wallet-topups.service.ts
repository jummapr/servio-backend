import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import { walletTopups } from '../db/index';
import { DrizzleService } from '../db/drizzle.service';
import { CONFIG } from '../config/config.module';
import type { AppConfig } from '../config/config';
import {
  PAYMENT_PROVIDER,
  type PaymentProvider,
} from '../payments/payment-provider.interface';
import { NotificationsService } from '../notifications/notifications.service';
import { FlagGuardService } from '../admin/flag-guard.service';
import {
  ConflictError,
  NotFoundError,
  UnprocessableError,
} from '../common/errors';
import { LedgerService, LedgerType, TxnDirection } from './ledger.service';
import { WalletLotsService } from './wallet-lots.service';

type Db = NodePgDatabase<typeof schema>;

/**
 * Customer wallet top-ups through the active payment provider.
 *
 * Same shape as the booking advance: create an order idempotently, verify the
 * checkout signature (or reconcile with the gateway), then credit the wallet
 * and record a funding lot tied to the captured payment so the money can later
 * be refunded to source.
 */
@Injectable()
export class WalletTopupsService {
  constructor(
    private readonly drizzle: DrizzleService,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly ledger: LedgerService,
    private readonly lots: WalletLotsService,
    private readonly notifications: NotificationsService,
    private readonly flagGuard: FlagGuardService,
  ) {}

  private db(): Db {
    return this.drizzle.get();
  }

  async createTopup(
    userId: string,
    amountPaisaInput: number,
    idempotencyKey?: string,
  ) {
    await this.flagGuard.assertOn('payments_enabled');
    await this.flagGuard.assertOn('wallet_enabled');

    const amountPaisa = Math.round(Number(amountPaisaInput));
    if (!Number.isInteger(amountPaisa) || amountPaisa <= 0) {
      throw new UnprocessableError('Amount must be a positive integer (paise)');
    }
    if (amountPaisa < this.config.wallet.topupMinPaisa) {
      throw new UnprocessableError(
        `Minimum top-up is ₹${(this.config.wallet.topupMinPaisa / 100).toFixed(2)}`,
      );
    }
    if (amountPaisa > this.config.wallet.topupMaxPaisa) {
      throw new UnprocessableError(
        `Maximum top-up is ₹${(this.config.wallet.topupMaxPaisa / 100).toFixed(2)}`,
      );
    }

    if (idempotencyKey) {
      const existing = await this.db()
        .select()
        .from(walletTopups)
        .where(eq(walletTopups.idempotencyKey, idempotencyKey))
        .limit(1)
        .then((rows) => rows[0] ?? null);
      if (existing) {
        if (existing.customerId !== userId) {
          throw new NotFoundError('Top-up not found');
        }
        return this.topupView(existing);
      }
    }

    const wallet = await this.ledger.getOrCreateWallet('customer', userId);
    if (!wallet) throw new NotFoundError('Wallet not found');
    if (
      Number(wallet.balancePaisa) + amountPaisa >
      this.config.wallet.maxBalancePaisa
    ) {
      throw new UnprocessableError(
        `Wallet balance cannot exceed ₹${(this.config.wallet.maxBalancePaisa / 100).toFixed(2)}`,
      );
    }

    const referenceId = `wallet-${randomUUID().slice(0, 8)}`;
    const order = await this.provider.createOrder({
      amountPaisa,
      currency: 'INR',
      referenceId,
      note: 'SERVIO wallet top-up',
    });

    try {
      const [row] = await this.db()
        .insert(walletTopups)
        .values({
          customerId: userId,
          amountPaisa,
          status: 'pending',
          gateway: order.gateway,
          gatewayOrderId: order.gatewayOrderId,
          idempotencyKey: idempotencyKey ?? `wallet-${randomUUID()}`,
        })
        .returning();
      if (!row) throw new Error('failed to create wallet top-up');
      return this.topupView(row, order.razorpayOrderId);
    } catch (err) {
      // A concurrent retry with the same key won the insert.
      if (idempotencyKey) {
        const existing = await this.db()
          .select()
          .from(walletTopups)
          .where(eq(walletTopups.idempotencyKey, idempotencyKey))
          .limit(1)
          .then((rows) => rows[0] ?? null);
        if (existing && existing.customerId === userId) {
          return this.topupView(existing);
        }
      }
      throw err;
    }
  }

  /** Settle a Razorpay checkout result (or reconcile on retry). */
  async verifyTopup(
    userId: string,
    topupId: string,
    proof?: { razorpayPaymentId?: string; razorpaySignature?: string },
  ) {
    const row = await this.getOwned(userId, topupId);
    if (row.status === 'paid' || row.status === 'refunded') {
      return this.paidView(row, true);
    }
    if (row.status !== 'pending') {
      throw new ConflictError(`Top-up is ${row.status}`);
    }

    let gatewayPaymentId: string;
    if (row.gateway === 'razorpay') {
      if (!row.gatewayOrderId) {
        throw new ConflictError('Top-up has no Razorpay order id');
      }
      if (proof?.razorpayPaymentId && proof.razorpaySignature) {
        if (!this.provider.verifyPaymentSignature) {
          throw new UnprocessableError(
            'Payment signature verification is not configured',
          );
        }
        const valid = this.provider.verifyPaymentSignature({
          gatewayOrderId: row.gatewayOrderId,
          gatewayPaymentId: proof.razorpayPaymentId,
          signature: proof.razorpaySignature,
        });
        if (!valid) {
          throw new UnprocessableError('Invalid Razorpay payment signature');
        }
        gatewayPaymentId = proof.razorpayPaymentId;
      } else {
        if (!this.provider.fetchCapturedPayment) {
          throw new UnprocessableError(
            'Gateway payment lookup is not configured',
          );
        }
        const captured = await this.provider.fetchCapturedPayment(
          row.gatewayOrderId,
        );
        if (!captured) {
          throw new ConflictError('Razorpay has not captured this payment yet');
        }
        if (captured.amountPaisa !== Number(row.amountPaisa)) {
          throw new UnprocessableError(
            'Captured amount does not match the top-up',
          );
        }
        gatewayPaymentId = captured.gatewayPaymentId;
      }
    } else {
      if (!row.gatewayOrderId) {
        throw new ConflictError('Top-up has no gateway order id');
      }
      const result = await this.provider.verifyPayment({
        gatewayOrderId: row.gatewayOrderId,
        gatewayPaymentId: `topup_local_${row.id.slice(0, 8)}`,
      });
      if (result.status !== 'paid') {
        throw new ConflictError('Top-up payment not captured');
      }
      gatewayPaymentId = result.gatewayPaymentId;
    }

    return this.settle(row, gatewayPaymentId);
  }

  /** Local/demo capture — real Razorpay top-ups settle via verify/webhook. */
  async confirmLocal(userId: string, topupId: string) {
    const row = await this.getOwned(userId, topupId);
    if (row.status === 'paid' || row.status === 'refunded') {
      return this.paidView(row, true);
    }
    if (row.status !== 'pending') {
      throw new ConflictError(`Top-up is ${row.status}`);
    }
    if (row.gateway !== 'local' || !row.gatewayOrderId) {
      throw new ConflictError(
        'Razorpay top-ups are captured by the signed webhook or verify',
      );
    }
    const result = await this.provider.verifyPayment({
      gatewayOrderId: row.gatewayOrderId,
      gatewayPaymentId: `topup_local_${row.id.slice(0, 8)}`,
    });
    if (result.status !== 'paid') {
      throw new ConflictError('Top-up payment not captured');
    }
    return this.settle(row, result.gatewayPaymentId);
  }

  async findByGatewayOrderId(gatewayOrderId: string) {
    return this.db()
      .select({ id: walletTopups.id })
      .from(walletTopups)
      .where(eq(walletTopups.gatewayOrderId, gatewayOrderId))
      .limit(1)
      .then((rows) => rows[0] ?? null);
  }

  /** Webhook path — the signature has already been verified. */
  async captureFromGateway(gatewayOrderId: string, gatewayPaymentId: string) {
    const row = await this.db()
      .select()
      .from(walletTopups)
      .where(eq(walletTopups.gatewayOrderId, gatewayOrderId))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    if (!row) throw new NotFoundError('Wallet top-up not found');
    if (row.status === 'paid' || row.status === 'refunded') {
      return this.paidView(row, true);
    }
    if (row.status !== 'pending') {
      throw new ConflictError(`Top-up is ${row.status}`);
    }
    return this.settle(row, gatewayPaymentId);
  }

  async getTopup(userId: string, topupId: string) {
    const row = await this.getOwned(userId, topupId);
    return {
      ...this.paidView(row, row.status !== 'pending'),
      amountPaisa: Number(row.amountPaisa),
      gateway: row.gateway,
      razorpayOrderId:
        row.gateway === 'razorpay'
          ? (row.gatewayOrderId ?? undefined)
          : undefined,
    };
  }

  private async getOwned(userId: string, topupId: string) {
    const row = await this.db()
      .select()
      .from(walletTopups)
      .where(eq(walletTopups.id, topupId))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    if (!row || row.customerId !== userId) {
      throw new NotFoundError('Top-up not found');
    }
    return row;
  }

  /** Credit once, idempotently, and create the refundable funding lot. */
  private async settle(
    row: typeof walletTopups.$inferSelect,
    gatewayPaymentId: string,
  ) {
    const result = await this.db().transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(walletTopups)
        .where(eq(walletTopups.id, row.id))
        .for('update')
        .limit(1);
      if (!locked) throw new NotFoundError('Top-up not found');
      if (locked.status === 'paid' || locked.status === 'refunded') {
        const wallet = await this.ledger.getOrCreateWalletWithinTx(
          tx,
          'customer',
          locked.customerId,
        );
        return {
          topupId: locked.id,
          status: locked.status,
          balancePaisa: Number(wallet?.balancePaisa ?? 0),
          idempotent: true,
        };
      }
      if (locked.status !== 'pending') {
        throw new ConflictError(`Top-up is ${locked.status}`);
      }

      const wallet = await this.ledger.getOrCreateWalletWithinTx(
        tx,
        'customer',
        locked.customerId,
      );
      if (!wallet) throw new NotFoundError('Wallet not found');

      await tx
        .update(walletTopups)
        .set({
          status: 'paid',
          gatewayPaymentId,
          paidAt: new Date(),
        })
        .where(eq(walletTopups.id, locked.id));

      const applied = await this.ledger.applyWithinTx(tx, {
        walletId: wallet.id,
        type: LedgerType.WALLET_TOPUP,
        direction: TxnDirection.CREDIT,
        amountPaisa: Number(locked.amountPaisa),
        referenceId: locked.id,
        metadata: {
          gateway: locked.gateway,
          gatewayPaymentId,
        },
      });

      await this.lots.createFundingWithinTx(tx, {
        walletId: wallet.id,
        source: 'topup',
        sourceId: locked.id,
        gateway: locked.gateway,
        gatewayPaymentId,
        gatewayOrderId: locked.gatewayOrderId,
        amountPaisa: Number(locked.amountPaisa),
        metadata: { topupId: locked.id },
      });

      return {
        topupId: locked.id,
        status: 'paid' as const,
        balancePaisa: applied.balanceAfterPaisa,
        idempotent: false,
      };
    });

    if (!result.idempotent) {
      // The money is already credited; a notification failure must not turn a
      // successful top-up into an error response.
      await this.notifications
        .create({
          userId: row.customerId,
          type: 'wallet_topup',
          title: `₹${(Number(row.amountPaisa) / 100).toFixed(2)} added to your wallet`,
          body: 'You can use it for your next booking.',
          data: { topupId: row.id, amountPaisa: Number(row.amountPaisa) },
        })
        .catch(() => undefined);
    }
    return result;
  }

  private paidView(row: typeof walletTopups.$inferSelect, idempotent: boolean) {
    return {
      topupId: row.id,
      status: row.status,
      idempotent,
    };
  }

  private topupView(
    row: typeof walletTopups.$inferSelect,
    razorpayOrderId?: string,
  ) {
    return {
      topupId: row.id,
      status: row.status,
      gateway: row.gateway,
      gatewayOrderId: row.gatewayOrderId,
      razorpayOrderId:
        razorpayOrderId ??
        (row.gateway === 'razorpay'
          ? (row.gatewayOrderId ?? undefined)
          : undefined),
      amountPaisa: row.status === 'pending' ? Number(row.amountPaisa) : 0,
    };
  }
}
