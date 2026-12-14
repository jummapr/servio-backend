import 'reflect-metadata';
import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import {
  bookingPayments,
  wallets,
  walletFundings,
  walletSpendFundings,
  walletSpends,
  walletTopups,
  walletWithdrawalRefunds,
  walletWithdrawals,
} from '../db/index';
import { DrizzleService } from '../db/drizzle.service';
import { NotFoundError, UnprocessableError } from '../common/errors';
import {
  LedgerService,
  LedgerType,
  TxnDirection,
  type LedgerType as LedgerTypeValue,
  type Tx,
} from './ledger.service';

type Db = NodePgDatabase<typeof schema>;

/** The slice of a funding lot the planners need. */
export interface FundingLotSnapshot {
  id: string;
  gateway: string;
  gatewayPaymentId: string | null;
  amountPaisa: number;
  consumedPaisa: number;
  refundedPaisa: number;
  createdAt: Date;
}

/** One funding lot's share of a spend or withdrawal. */
export interface LotAllocation {
  fundingId: string;
  amountPaisa: number;
}

export type WalletSpendReference = 'booking' | 'job';

function remainingPaisa(lot: FundingLotSnapshot): number {
  return Math.max(0, lot.amountPaisa - lot.consumedPaisa - lot.refundedPaisa);
}

function assertPositiveAmount(amountPaisa: number): number {
  const amount = Math.round(amountPaisa);
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new UnprocessableError('Amount must be a positive integer (paise)');
  }
  return amount;
}

/**
 * Plan a FIFO allocation across lots.
 *
 * Returns `null` when the lots cannot cover the amount, so callers can throw a
 * precise error with the available figure.
 */
export function planLots(
  lots: FundingLotSnapshot[],
  amountPaisa: number,
  options: { refundableOnly: boolean },
): LotAllocation[] | null {
  const amount = assertPositiveAmount(amountPaisa);
  const ordered = [...lots].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
  );
  const allocations: LotAllocation[] = [];
  let open = amount;

  for (const lot of ordered) {
    if (open <= 0) break;
    if (options.refundableOnly) {
      if (lot.gateway === 'none' || !lot.gatewayPaymentId) continue;
    }
    const available = remainingPaisa(lot);
    if (available <= 0) continue;
    const take = Math.min(available, open);
    allocations.push({ fundingId: lot.id, amountPaisa: take });
    open -= take;
  }

  return open <= 0 ? allocations : null;
}

export function planSpend(
  lots: FundingLotSnapshot[],
  amountPaisa: number,
): LotAllocation[] | null {
  return planLots(lots, amountPaisa, { refundableOnly: false });
}

export function planWithdrawal(
  lots: FundingLotSnapshot[],
  amountPaisa: number,
): LotAllocation[] | null {
  return planLots(lots, amountPaisa, { refundableOnly: true });
}

function snapshot(lot: typeof walletFundings.$inferSelect): FundingLotSnapshot {
  return {
    id: lot.id,
    gateway: lot.gateway,
    gatewayPaymentId: lot.gatewayPaymentId,
    amountPaisa: Number(lot.amountPaisa),
    consumedPaisa: Number(lot.consumedPaisa),
    refundedPaisa: Number(lot.refundedPaisa),
    createdAt: lot.createdAt,
  };
}

/**
 * Funding lots, wallet spends, and withdrawal reservations.
 *
 * This is the part of the wallet that makes balance reversible and refundable:
 *
 * - A credit creates a lot tied to the captured gateway payment.
 * - A wallet payment consumes lots FIFO and records where the money came from.
 * - A pre-start cancellation reverses the spend and restores the same lots.
 * - A withdrawal reserves the refundable remainder of lots before the gateway
 *   call, and releases the reservation if the refund fails.
 */
@Injectable()
export class WalletLotsService {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly ledger: LedgerService,
  ) {}

  private db(): Db {
    return this.drizzle.get();
  }

  /** Creates the funding lot for money entering the wallet. */
  async createFundingWithinTx(
    tx: Tx,
    input: {
      walletId: string;
      source: 'booking_refund' | 'topup' | 'booking_excess';
      sourceId?: string | null;
      gateway: string;
      gatewayPaymentId?: string | null;
      gatewayOrderId?: string | null;
      amountPaisa: number;
      metadata?: Record<string, unknown>;
    },
  ) {
    const amountPaisa = assertPositiveAmount(input.amountPaisa);
    const [row] = await tx
      .insert(walletFundings)
      .values({
        walletId: input.walletId,
        source: input.source,
        sourceId: input.sourceId ?? null,
        gateway: input.gateway,
        gatewayPaymentId: input.gatewayPaymentId ?? null,
        gatewayOrderId: input.gatewayOrderId ?? null,
        amountPaisa,
        metadata: input.metadata ?? {},
      })
      .returning();
    if (!row) throw new Error('failed to create wallet funding lot');
    return row;
  }

  /** Refundable remainder of a wallet (source refunds only). */
  async getWithdrawablePaisa(walletId: string): Promise<number> {
    const lots = await this.db()
      .select()
      .from(walletFundings)
      .where(eq(walletFundings.walletId, walletId));
    return lots
      .map(snapshot)
      .filter((lot) => lot.gateway !== 'none' && !!lot.gatewayPaymentId)
      .reduce((sum, lot) => sum + remainingPaisa(lot), 0);
  }

  async getSpendForReference(
    referenceType: WalletSpendReference,
    referenceId: string,
  ) {
    return this.db()
      .select()
      .from(walletSpends)
      .where(
        and(
          eq(walletSpends.referenceType, referenceType),
          eq(walletSpends.referenceId, referenceId),
        ),
      )
      .limit(1)
      .then((rows) => rows[0] ?? null);
  }

  async getSpendForReferenceWithinTx(
    tx: Tx,
    referenceType: WalletSpendReference,
    referenceId: string,
  ) {
    return tx
      .select()
      .from(walletSpends)
      .where(
        and(
          eq(walletSpends.referenceType, referenceType),
          eq(walletSpends.referenceId, referenceId),
        ),
      )
      .for('update')
      .limit(1)
      .then((rows) => rows[0] ?? null);
  }

  /**
   * Debit the wallet and consume funding lots FIFO. The ledger entry and lot
   * updates happen in the caller's transaction.
   */
  async spendWithinTx(
    tx: Tx,
    input: {
      walletId: string;
      amountPaisa: number;
      referenceType: WalletSpendReference;
      referenceId: string;
      ledgerType: LedgerTypeValue;
      metadata?: Record<string, unknown>;
    },
  ) {
    const amountPaisa = assertPositiveAmount(input.amountPaisa);

    const [wallet] = await tx
      .select()
      .from(wallets)
      .where(eq(wallets.id, input.walletId))
      .for('update')
      .limit(1);
    if (!wallet) throw new NotFoundError('Wallet not found');
    if (Number(wallet.balancePaisa) < amountPaisa) {
      throw new UnprocessableError(
        `Insufficient wallet balance (has ₹${(Number(wallet.balancePaisa) / 100).toFixed(2)}, needs ₹${(amountPaisa / 100).toFixed(2)})`,
      );
    }

    const lotRows = await tx
      .select()
      .from(walletFundings)
      .where(eq(walletFundings.walletId, input.walletId))
      .for('update');
    // The wallet row can be higher than the sum of lots for legacy balances
    // (admin refunds credited before lots existed). Those balances are still
    // spendable; the spend simply has no refundable allocation.
    const allocations = planSpend(lotRows.map(snapshot), amountPaisa) ?? [];

    const [spend] = await tx
      .insert(walletSpends)
      .values({
        walletId: input.walletId,
        referenceType: input.referenceType,
        referenceId: input.referenceId,
        amountPaisa,
        status: 'spent',
      })
      .returning();
    if (!spend) throw new Error('failed to create wallet spend');

    for (const allocation of allocations) {
      await tx
        .update(walletFundings)
        .set({
          consumedPaisa: sql`${walletFundings.consumedPaisa} + ${allocation.amountPaisa}`,
        })
        .where(eq(walletFundings.id, allocation.fundingId));
      await tx.insert(walletSpendFundings).values({
        spendId: spend.id,
        fundingId: allocation.fundingId,
        amountPaisa: allocation.amountPaisa,
      });
    }

    await this.ledger.applyWithinTx(tx, {
      walletId: input.walletId,
      type: input.ledgerType,
      direction: TxnDirection.DEBIT,
      amountPaisa,
      referenceId: input.referenceId,
      metadata: {
        ...(input.metadata ?? {}),
        spendId: spend.id,
        allocations,
      },
    });

    return { spendId: spend.id, amountPaisa, allocations };
  }

  /**
   * Reverse all or part of a wallet spend, restoring the lots that paid for it.
   * Used when a wallet-funded booking is cancelled before start and when a
   * quote below the advance returns the excess.
   */
  async reverseSpendWithinTx(
    tx: Tx,
    input: {
      spendId: string;
      amountPaisa: number;
      reason: string;
    },
  ): Promise<number> {
    const [spend] = await tx
      .select()
      .from(walletSpends)
      .where(eq(walletSpends.id, input.spendId))
      .for('update')
      .limit(1);
    if (!spend) throw new NotFoundError('Wallet spend not found');

    const available = Number(spend.amountPaisa) - Number(spend.reversedPaisa);
    const amount = Math.min(assertPositiveAmount(input.amountPaisa), available);
    if (amount <= 0) return 0;

    const allocationRows = await tx
      .select()
      .from(walletSpendFundings)
      .where(eq(walletSpendFundings.spendId, spend.id))
      .for('update');

    let open = amount;
    for (const allocation of allocationRows.sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
    )) {
      if (open <= 0) break;
      const allocationAvailable =
        Number(allocation.amountPaisa) - Number(allocation.reversedPaisa);
      if (allocationAvailable <= 0) continue;
      const restore = Math.min(allocationAvailable, open);
      await tx
        .update(walletSpendFundings)
        .set({
          reversedPaisa: sql`${walletSpendFundings.reversedPaisa} + ${restore}`,
        })
        .where(eq(walletSpendFundings.id, allocation.id));
      await tx
        .update(walletFundings)
        .set({
          consumedPaisa: sql`greatest(0, ${walletFundings.consumedPaisa} - ${restore})`,
        })
        .where(eq(walletFundings.id, allocation.fundingId));
      open -= restore;
    }

    // The wallet debit is reversed in full even when no funding lots remain
    // (a legacy balance). Lot restoration is best-effort on top of that.
    const reversed = amount;

    const nextReversed = Number(spend.reversedPaisa) + reversed;
    const fullyReversed = nextReversed >= Number(spend.amountPaisa);
    await tx
      .update(walletSpends)
      .set({
        reversedPaisa: nextReversed,
        status: fullyReversed ? 'reversed' : 'spent',
        reversedAt: fullyReversed ? new Date() : spend.reversedAt,
      })
      .where(eq(walletSpends.id, spend.id));

    await this.ledger.applyWithinTx(tx, {
      walletId: spend.walletId,
      type: LedgerType.REFUND,
      direction: TxnDirection.CREDIT,
      amountPaisa: reversed,
      referenceId: spend.id,
      metadata: {
        reason: input.reason,
        spendId: spend.id,
        referenceType: spend.referenceType,
        referenceId: spend.referenceId,
      },
    });

    return reversed;
  }

  /**
   * Reserve refundable lots for a withdrawal and record one refund row per
   * lot. The caller inserts the withdrawal row first (so it has an id) and
   * debits the wallet.
   */
  async planWithdrawalWithinTx(
    tx: Tx,
    input: {
      walletId: string;
      withdrawalId: string;
      amountPaisa: number;
    },
  ) {
    const amountPaisa = assertPositiveAmount(input.amountPaisa);

    const [wallet] = await tx
      .select()
      .from(wallets)
      .where(eq(wallets.id, input.walletId))
      .for('update')
      .limit(1);
    if (!wallet) throw new NotFoundError('Wallet not found');
    if (Number(wallet.balancePaisa) < amountPaisa) {
      throw new UnprocessableError(
        `Insufficient wallet balance (has ₹${(Number(wallet.balancePaisa) / 100).toFixed(2)}, needs ₹${(amountPaisa / 100).toFixed(2)})`,
      );
    }

    const lotRows = await tx
      .select()
      .from(walletFundings)
      .where(eq(walletFundings.walletId, input.walletId))
      .for('update');
    const lots = lotRows.map(snapshot);
    const allocations = planWithdrawal(lots, amountPaisa);
    if (!allocations) {
      const available = lots
        .filter((lot) => lot.gateway !== 'none' && !!lot.gatewayPaymentId)
        .reduce((sum, lot) => sum + remainingPaisa(lot), 0);
      throw new UnprocessableError(
        `Only ₹${(available / 100).toFixed(2)} can be refunded to your original payment method`,
      );
    }

    const byId = new Map(lots.map((lot) => [lot.id, lot]));
    const refundRows: Array<{ fundingId: string; id: string }> = [];
    for (const allocation of allocations) {
      await tx
        .update(walletFundings)
        .set({
          refundedPaisa: sql`${walletFundings.refundedPaisa} + ${allocation.amountPaisa}`,
        })
        .where(eq(walletFundings.id, allocation.fundingId));
      const [refundRow] = await tx
        .insert(walletWithdrawalRefunds)
        .values({
          withdrawalId: input.withdrawalId,
          fundingId: allocation.fundingId,
          amountPaisa: allocation.amountPaisa,
          status: 'pending',
        })
        .returning({ id: walletWithdrawalRefunds.id });
      if (!refundRow) {
        throw new Error('failed to reserve withdrawal refund');
      }
      refundRows.push({ fundingId: allocation.fundingId, id: refundRow.id });
    }

    return allocations.map((allocation) => {
      const refundId = refundRows.find(
        (row) => row.fundingId === allocation.fundingId,
      )?.id;
      if (!refundId) {
        throw new Error('failed to reserve withdrawal refund');
      }
      return {
        ...allocation,
        refundId,
        gateway: byId.get(allocation.fundingId)?.gateway ?? 'none',
        gatewayPaymentId:
          byId.get(allocation.fundingId)?.gatewayPaymentId ?? null,
      };
    });
  }

  async listWithdrawalRefunds(withdrawalId: string) {
    return this.db()
      .select()
      .from(walletWithdrawalRefunds)
      .where(eq(walletWithdrawalRefunds.withdrawalId, withdrawalId));
  }

  async getWithdrawalRefundWithinTx(tx: Tx, refundId: string) {
    return tx
      .select()
      .from(walletWithdrawalRefunds)
      .where(eq(walletWithdrawalRefunds.id, refundId))
      .for('update')
      .limit(1)
      .then((rows) => rows[0] ?? null);
  }

  async markWithdrawalRefund(
    refundId: string,
    input: {
      gatewayRefundId?: string | null;
      status: 'pending' | 'processed' | 'failed';
    },
  ) {
    const set: {
      status: 'pending' | 'processed' | 'failed';
      gatewayRefundId?: string;
    } = { status: input.status };
    if (input.gatewayRefundId) set.gatewayRefundId = input.gatewayRefundId;
    await this.db()
      .update(walletWithdrawalRefunds)
      .set(set)
      .where(eq(walletWithdrawalRefunds.id, refundId));
  }

  /**
   * A gateway refund failed: release the lot reservation, put the money back
   * in the wallet, and mark the per-lot row failed.
   */
  async failWithdrawalRefundWithinTx(
    tx: Tx,
    refundId: string,
    reason: string,
  ): Promise<number> {
    const [row] = await tx
      .select()
      .from(walletWithdrawalRefunds)
      .where(eq(walletWithdrawalRefunds.id, refundId))
      .for('update')
      .limit(1);
    if (!row) throw new NotFoundError('Withdrawal refund not found');
    if (row.status === 'failed') return 0;

    await tx
      .update(walletFundings)
      .set({
        refundedPaisa: sql`greatest(0, ${walletFundings.refundedPaisa} - ${row.amountPaisa})`,
      })
      .where(eq(walletFundings.id, row.fundingId));

    const [withdrawal] = await tx
      .select({
        customerId: walletWithdrawals.customerId,
        walletId: walletWithdrawals.walletId,
      })
      .from(walletWithdrawals)
      .where(eq(walletWithdrawals.id, row.withdrawalId))
      .limit(1);

    if (withdrawal) {
      await this.ledger.applyWithinTx(tx, {
        walletId: withdrawal.walletId,
        type: LedgerType.REFUND,
        direction: TxnDirection.CREDIT,
        amountPaisa: Number(row.amountPaisa),
        referenceId: row.id,
        metadata: {
          reason: 'withdrawal_refund_failed',
          withdrawalId: row.withdrawalId,
          failureReason: reason,
        },
      });
    }

    await tx
      .update(walletWithdrawalRefunds)
      .set({ status: 'failed' })
      .where(eq(walletWithdrawalRefunds.id, row.id));

    return Number(row.amountPaisa);
  }

  /** A refund that had been reserved failed; remove it from the source row. */
  async releaseSourceRefundedWithinTx(
    tx: Tx,
    fundingId: string,
    amountPaisa: number,
  ): Promise<void> {
    const amount = assertPositiveAmount(amountPaisa);
    const [funding] = await tx
      .select()
      .from(walletFundings)
      .where(eq(walletFundings.id, fundingId))
      .limit(1);
    if (!funding || !funding.sourceId) return;

    if (funding.source === 'booking_refund') {
      const [booking] = await tx
        .select()
        .from(bookingPayments)
        .where(eq(bookingPayments.id, funding.sourceId))
        .for('update')
        .limit(1);
      if (!booking) return;
      const refunded = Math.max(0, Number(booking.refundedPaisa) - amount);
      await tx
        .update(bookingPayments)
        .set({
          refundedPaisa: refunded,
          status: booking.status === 'refunded' ? 'credited' : booking.status,
        })
        .where(eq(bookingPayments.id, booking.id));
    }

    if (funding.source === 'topup') {
      const [topup] = await tx
        .select()
        .from(walletTopups)
        .where(eq(walletTopups.id, funding.sourceId))
        .for('update')
        .limit(1);
      if (!topup) return;
      const refunded = Math.max(0, Number(topup.refundedPaisa) - amount);
      await tx
        .update(walletTopups)
        .set({
          refundedPaisa: refunded,
          status: topup.status === 'refunded' ? 'paid' : topup.status,
        })
        .where(eq(walletTopups.id, topup.id));
    }
  }

  /**
   * The source booking/top-up now has some of its captured money refunded.
   * Keeps their `refunded_paisa` authoritative so admin refunds and the wallet
   * can never return the same paise twice.
   */
  async updateSourceRefundedWithinTx(
    tx: Tx,
    fundingId: string,
    amountPaisa: number,
  ): Promise<void> {
    const amount = assertPositiveAmount(amountPaisa);
    const [funding] = await tx
      .select()
      .from(walletFundings)
      .where(eq(walletFundings.id, fundingId))
      .limit(1);
    if (!funding || !funding.sourceId) return;

    if (funding.source === 'booking_refund') {
      const [booking] = await tx
        .select()
        .from(bookingPayments)
        .where(eq(bookingPayments.id, funding.sourceId))
        .for('update')
        .limit(1);
      if (!booking) return;
      const refunded = Number(booking.refundedPaisa) + amount;
      await tx
        .update(bookingPayments)
        .set({
          refundedPaisa: refunded,
          status:
            refunded >= Number(booking.amountPaisa)
              ? 'refunded'
              : booking.status,
        })
        .where(eq(bookingPayments.id, booking.id));
    }

    if (funding.source === 'topup') {
      const [topup] = await tx
        .select()
        .from(walletTopups)
        .where(eq(walletTopups.id, funding.sourceId))
        .for('update')
        .limit(1);
      if (!topup) return;
      const refunded = Number(topup.refundedPaisa) + amount;
      await tx
        .update(walletTopups)
        .set({
          refundedPaisa: refunded,
          status:
            refunded >= Number(topup.amountPaisa) ? 'refunded' : topup.status,
        })
        .where(eq(walletTopups.id, topup.id));
    }
  }
}
