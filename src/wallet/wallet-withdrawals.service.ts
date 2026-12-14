import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import {
  wallets,
  walletWithdrawalRefunds,
  walletWithdrawals,
} from '../db/index';
import { DrizzleService } from '../db/drizzle.service';
import { CONFIG } from '../config/config.module';
import type { AppConfig } from '../config/config';
import {
  PAYMENT_PROVIDER,
  type PaymentProvider,
} from '../payments/payment-provider.interface';
import { NotificationsService } from '../notifications/notifications.service';
import { FlagGuardService } from '../admin/flag-guard.service';
import { NotFoundError, UnprocessableError } from '../common/errors';
import { LedgerService, LedgerType, TxnDirection } from './ledger.service';
import { WalletLotsService } from './wallet-lots.service';

type Db = NodePgDatabase<typeof schema>;

interface RefundOutcome {
  refundId: string;
  fundingId: string;
  amountPaisa: number;
  ok: boolean;
  gatewayRefundId?: string;
  providerStatus?: 'processed' | 'pending';
  reason?: string;
}

/**
 * Wallet withdrawal = refund to the original payment method(s).
 *
 * Razorpay only refunds to the instrument that paid, so a withdrawal walks the
 * customer's funding lots FIFO and issues one refund per captured gateway
 * payment. Lots are reserved in the same transaction as the wallet debit; a
 * failed refund puts the money back and releases the reservation.
 */
@Injectable()
export class WalletWithdrawalsService {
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

  async requestWithdrawal(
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
    if (amountPaisa < this.config.wallet.withdrawalMinPaisa) {
      throw new UnprocessableError(
        `Minimum refund is ₹${(this.config.wallet.withdrawalMinPaisa / 100).toFixed(2)}`,
      );
    }

    if (idempotencyKey) {
      const existing = await this.db()
        .select()
        .from(walletWithdrawals)
        .where(eq(walletWithdrawals.idempotencyKey, idempotencyKey))
        .limit(1)
        .then((rows) => rows[0] ?? null);
      if (existing) {
        if (existing.customerId !== userId) {
          throw new NotFoundError('Withdrawal not found');
        }
        return this.view(existing);
      }
    }

    const wallet = await this.ledger.getOrCreateWallet('customer', userId);
    if (!wallet) throw new NotFoundError('Wallet not found');

    const withdrawalId = randomUUID();
    let allocations: Awaited<
      ReturnType<WalletLotsService['planWithdrawalWithinTx']>
    >;
    try {
      allocations = await this.db().transaction(async (tx) => {
        const [lockedWallet] = await tx
          .select()
          .from(wallets)
          .where(eq(wallets.id, wallet.id))
          .for('update')
          .limit(1);
        if (!lockedWallet) throw new NotFoundError('Wallet not found');

        const [withdrawal] = await tx
          .insert(walletWithdrawals)
          .values({
            id: withdrawalId,
            customerId: userId,
            walletId: wallet.id,
            amountPaisa,
            status: 'processing',
            idempotencyKey: idempotencyKey ?? `wallet-withdraw-${withdrawalId}`,
          })
          .returning();
        if (!withdrawal) throw new Error('failed to create withdrawal');

        const planned = await this.lots.planWithdrawalWithinTx(tx, {
          walletId: wallet.id,
          withdrawalId: withdrawal.id,
          amountPaisa,
        });

        await this.ledger.applyWithinTx(tx, {
          walletId: wallet.id,
          type: LedgerType.WALLET_WITHDRAWAL,
          direction: TxnDirection.DEBIT,
          amountPaisa,
          referenceId: withdrawal.id,
          metadata: {
            withdrawalId: withdrawal.id,
            allocations: planned.map((item) => ({
              fundingId: item.fundingId,
              amountPaisa: item.amountPaisa,
            })),
          },
        });

        return planned;
      });
    } catch (err) {
      if (idempotencyKey) {
        const existing = await this.db()
          .select()
          .from(walletWithdrawals)
          .where(eq(walletWithdrawals.idempotencyKey, idempotencyKey))
          .limit(1)
          .then((rows) => rows[0] ?? null);
        if (existing && existing.customerId === userId) {
          return this.view(existing);
        }
      }
      throw err;
    }

    const outcomes: RefundOutcome[] = [];
    for (const allocation of allocations) {
      if (!allocation.refundId) {
        outcomes.push({
          refundId: '',
          fundingId: allocation.fundingId,
          amountPaisa: allocation.amountPaisa,
          ok: false,
          reason: 'Missing withdrawal refund row',
        });
        continue;
      }
      if (!allocation.gatewayPaymentId) {
        outcomes.push({
          refundId: allocation.refundId,
          fundingId: allocation.fundingId,
          amountPaisa: allocation.amountPaisa,
          ok: false,
          reason: 'Original payment cannot be refunded',
        });
        continue;
      }
      try {
        const refund = await this.provider.refund({
          gatewayPaymentId: allocation.gatewayPaymentId,
          amountPaisa: allocation.amountPaisa,
          referenceId: withdrawalId,
        });
        outcomes.push({
          refundId: allocation.refundId,
          fundingId: allocation.fundingId,
          amountPaisa: allocation.amountPaisa,
          ok: true,
          gatewayRefundId: refund.gatewayRefundId,
          providerStatus: refund.status,
        });
      } catch (err) {
        outcomes.push({
          refundId: allocation.refundId,
          fundingId: allocation.fundingId,
          amountPaisa: allocation.amountPaisa,
          ok: false,
          reason: err instanceof Error ? err.message : 'Refund failed',
        });
      }
    }

    const finalized = await this.finalize(withdrawalId, outcomes);
    await this.notify(userId, finalized.status, amountPaisa, withdrawalId);

    return this.view(finalized);
  }

  /**
   * Apply the gateway outcomes. Successful portions update the source row and
   * stay reserved; failed portions return to the wallet and release the lot.
   */
  private async finalize(
    withdrawalId: string,
    outcomes: RefundOutcome[],
  ): Promise<typeof walletWithdrawals.$inferSelect> {
    return this.db().transaction(async (tx) => {
      let failed = 0;
      let firstFailure: string | null = null;

      for (const outcome of outcomes) {
        if (!outcome.refundId) {
          failed += 1;
          firstFailure ??= outcome.reason ?? 'Refund failed';
          continue;
        }
        if (outcome.ok) {
          await tx
            .update(walletWithdrawalRefunds)
            .set({
              gatewayRefundId: outcome.gatewayRefundId ?? null,
              status:
                outcome.providerStatus === 'processed'
                  ? 'processed'
                  : 'pending',
            })
            .where(eq(walletWithdrawalRefunds.id, outcome.refundId));
          await this.lots.updateSourceRefundedWithinTx(
            tx,
            outcome.fundingId,
            outcome.amountPaisa,
          );
        } else {
          failed += 1;
          firstFailure ??= outcome.reason ?? 'Refund failed';
          await this.lots.failWithdrawalRefundWithinTx(
            tx,
            outcome.refundId,
            outcome.reason ?? 'Refund failed',
          );
        }
      }

      const [row] = await tx
        .update(walletWithdrawals)
        .set({
          status: failed > 0 ? 'failed' : 'processed',
          failureReason: firstFailure,
          processedAt: failed === 0 ? new Date() : null,
        })
        .where(eq(walletWithdrawals.id, withdrawalId))
        .returning();
      if (!row) throw new NotFoundError('Withdrawal not found');
      return row;
    });
  }

  /**
   * Razorpay refund webhook: finalize a pending refund or reverse a failed one.
   * The signature has already been verified by the caller.
   */
  async handleRefundWebhook(
    gatewayRefundId: string,
    status: 'processed' | 'failed',
  ) {
    const row = await this.db()
      .select()
      .from(walletWithdrawalRefunds)
      .where(eq(walletWithdrawalRefunds.gatewayRefundId, gatewayRefundId))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    if (!row) return null;

    if (status === 'failed') {
      const withdrawal = await this.db().transaction(async (tx) => {
        await this.lots.failWithdrawalRefundWithinTx(
          tx,
          row.id,
          'gateway_refund_failed',
        );
        await this.lots.releaseSourceRefundedWithinTx(
          tx,
          row.fundingId,
          Number(row.amountPaisa),
        );
        const [updated] = await tx
          .update(walletWithdrawals)
          .set({
            status: 'failed',
            failureReason: 'gateway_refund_failed',
          })
          .where(eq(walletWithdrawals.id, row.withdrawalId))
          .returning();
        return updated ?? null;
      });
      if (withdrawal) {
        await this.notify(
          withdrawal.customerId,
          'failed',
          Number(withdrawal.amountPaisa),
          withdrawal.id,
        );
      }
      return withdrawal;
    }

    // processed
    await this.lots.markWithdrawalRefund(row.id, {
      gatewayRefundId,
      status: 'processed',
    });
    const refunds = await this.lots.listWithdrawalRefunds(row.withdrawalId);
    const allProcessed = refunds.every(
      (refund) => refund.status === 'processed',
    );
    if (allProcessed) {
      await this.db()
        .update(walletWithdrawals)
        .set({ status: 'processed', processedAt: new Date() })
        .where(eq(walletWithdrawals.id, row.withdrawalId));
    }
    return null;
  }

  async getWithdrawal(userId: string, withdrawalId: string) {
    const row = await this.db()
      .select()
      .from(walletWithdrawals)
      .where(eq(walletWithdrawals.id, withdrawalId))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    if (!row || row.customerId !== userId) {
      throw new NotFoundError('Withdrawal not found');
    }
    return this.view(row);
  }

  private async view(row: typeof walletWithdrawals.$inferSelect) {
    const wallet = await this.ledger.getWalletForUser(
      row.customerId,
      'customer',
    );
    const refunds = await this.lots.listWithdrawalRefunds(row.id);
    return {
      withdrawalId: row.id,
      status: row.status,
      amountPaisa: Number(row.amountPaisa),
      balancePaisa: Number(wallet?.balancePaisa ?? 0),
      withdrawablePaisa: wallet
        ? await this.lots.getWithdrawablePaisa(wallet.id)
        : 0,
      gatewayRefundIds: refunds
        .map((refund) => refund.gatewayRefundId)
        .filter((id): id is string => Boolean(id)),
      failureReason: row.failureReason,
      createdAt: row.createdAt,
      processedAt: row.processedAt,
    };
  }

  private async notify(
    userId: string,
    status: string,
    amountPaisa: number,
    withdrawalId: string,
  ) {
    const amount = `₹${(amountPaisa / 100).toFixed(2)}`;
    const input =
      status === 'failed'
        ? {
            userId,
            type: 'wallet_refund_failed',
            title: `Refund of ${amount} could not be completed`,
            body: 'The amount is back in your wallet.',
            data: { withdrawalId, amountPaisa },
          }
        : {
            userId,
            type: 'wallet_refund',
            title: `Refund of ${amount} initiated`,
            body: 'It will reach your original payment method in 5–7 working days.',
            data: { withdrawalId, amountPaisa },
          };
    // The withdrawal is already final; a notification failure must not turn it
    // into an error response.
    await this.notifications.create(input).catch(() => undefined);
  }
}
