import 'reflect-metadata';
import { Injectable } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { DrizzleService } from '../db/drizzle.service';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import { wallets, ledgerEntries } from '../db/index';
import { ConflictError, NotFoundError } from '../common/errors';

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export const LedgerType = {
  JOB_CREDIT: 'job_credit', // worker earnings (online: after commission)
  COMMISSION_DEBIT: 'commission_debit', // offline: commission recorded as pending
  COMMISSION_CLEARED: 'commission_cleared', // worker paid off the pending commission
  PAYOUT: 'payout',
  REFUND: 'refund',
  ADJUSTMENT: 'adjustment',
  WALLET_TOPUP: 'wallet_topup',
  /** A cancelled booking advance moved into the customer wallet. */
  BOOKING_CREDIT: 'booking_credit',
  /** The booking advance paid from the customer wallet. */
  BOOKING_PAYMENT: 'booking_payment',
  /** The final job bill paid from the customer wallet. */
  JOB_PAYMENT: 'job_payment',
  /** A wallet withdrawal/refund to the original payment method. */
  WALLET_WITHDRAWAL: 'wallet_withdrawal',
} as const;
export type LedgerType = (typeof LedgerType)[keyof typeof LedgerType];

export const TxnDirection = {
  DEBIT: 'debit',
  CREDIT: 'credit',
} as const;
export type TxnDirection = (typeof TxnDirection)[keyof typeof TxnDirection];

/**
 * P05 — the append-only double-entry ledger.
 *
 * The ONLY way to change a wallet balance. Every entry writes a row with the
 * resulting `balanceAfterPaisa` snapshot. Wallets are created lazily; balance
 * is read back from the sum of the latest entry (or the cached balance column
 * kept in lockstep with the ledger inside the same transaction).
 */
@Injectable()
export class LedgerService {
  constructor(private readonly drizzle: DrizzleService) {}

  private db(): Db {
    return this.drizzle.get();
  }

  /** Gets (or lazily creates) the wallet for an owner. */
  async getOrCreateWallet(ownerType: 'worker' | 'customer', ownerId: string) {
    const existing = await this.db()
      .select()
      .from(wallets)
      .where(
        and(eq(wallets.ownerType, ownerType), eq(wallets.ownerId, ownerId)),
      )
      .limit(1)
      .then((rows) => rows[0]);
    if (existing) return existing;
    const rows = await this.db()
      .insert(wallets)
      .values({ ownerType, ownerId, balancePaisa: 0, lockedPaisa: 0 })
      .onConflictDoNothing()
      .returning();
    return (
      rows[0] ??
      (await this.db()
        .select()
        .from(wallets)
        .where(
          and(eq(wallets.ownerType, ownerType), eq(wallets.ownerId, ownerId)),
        )
        .limit(1)
        .then((r) => r[0]))
    );
  }

  /**
   * Gets (or lazily creates) the wallet for an owner inside an open
   * transaction. Money paths that already hold locks use this instead of
   * `getOrCreateWallet`, which opens its own connection.
   */
  async getOrCreateWalletWithinTx(
    tx: Tx,
    ownerType: 'worker' | 'customer',
    ownerId: string,
  ) {
    const existing = await tx
      .select()
      .from(wallets)
      .where(
        and(eq(wallets.ownerType, ownerType), eq(wallets.ownerId, ownerId)),
      )
      .limit(1)
      .then((rows) => rows[0]);
    if (existing) return existing;
    const rows = await tx
      .insert(wallets)
      .values({ ownerType, ownerId, balancePaisa: 0, lockedPaisa: 0 })
      .onConflictDoNothing()
      .returning();
    return (
      rows[0] ??
      (await tx
        .select()
        .from(wallets)
        .where(
          and(eq(wallets.ownerType, ownerType), eq(wallets.ownerId, ownerId)),
        )
        .limit(1)
        .then((r) => r[0]))
    );
  }

  /** The worker's wallet by auth user id (resolves worker → wallet). */
  async getWalletForUser(userId: string, ownerType: 'worker' | 'customer') {
    const w = await this.db()
      .select()
      .from(wallets)
      .where(and(eq(wallets.ownerType, ownerType), eq(wallets.ownerId, userId)))
      .limit(1)
      .then((rows) => rows[0]);
    return w ?? null;
  }

  /**
   * Applies a ledger entry to a wallet inside an open transaction.
   * `balance_after` = current balance + credit / - debit.
   */
  async applyWithinTx(
    tx: Tx,
    input: LedgerEntryInput,
  ): Promise<{ balanceAfterPaisa: number }> {
    const amount = Math.round(input.amountPaisa);
    if (amount <= 0) {
      throw new ConflictError('Ledger amount must be positive');
    }
    const [wallet] = await tx
      .select()
      .from(wallets)
      .where(eq(wallets.id, input.walletId))
      .for('update')
      .limit(1);
    if (!wallet) throw new NotFoundError('Wallet not found');

    const delta = input.direction === TxnDirection.CREDIT ? amount : -amount;
    const balanceAfter = Number(wallet.balancePaisa) + delta;
    if (balanceAfter < 0) {
      throw new ConflictError(
        `Insufficient wallet balance (has ₹${(Number(wallet.balancePaisa) / 100).toFixed(2)}, needs ₹${(amount / 100).toFixed(2)})`,
      );
    }

    await tx
      .update(wallets)
      .set({ balancePaisa: balanceAfter })
      .where(eq(wallets.id, wallet.id));
    await tx.insert(ledgerEntries).values({
      walletId: input.walletId,
      jobId: input.jobId ?? null,
      type: input.type,
      direction: input.direction,
      amountPaisa: amount,
      balanceAfterPaisa: balanceAfter,
      referenceId: input.referenceId ?? null,
      metadata: input.metadata ?? {},
    });
    return { balanceAfterPaisa: balanceAfter };
  }

  /**
   * Applies a ledger entry to a wallet (self-opened transaction) — the common
   * single-wallet case. For multi-wallet/composed flows use `applyWithinTx`.
   */
  apply(input: LedgerEntryInput): Promise<{ balanceAfterPaisa: number }> {
    return this.db().transaction(async (tx) => this.applyWithinTx(tx, input));
  }

  /** Full ledger history for a wallet, newest first. */
  async history(walletId: string, limit = 50) {
    return this.db()
      .select()
      .from(ledgerEntries)
      .where(eq(ledgerEntries.walletId, walletId))
      .orderBy(desc(ledgerEntries.createdAt))
      .limit(Math.min(Math.max(limit, 1), 200));
  }
}

export interface LedgerEntryInput {
  walletId: string;
  type: LedgerType;
  direction: TxnDirection;
  amountPaisa: number;
  referenceId?: string | null;
  jobId?: string | null;
  metadata?: Record<string, unknown>;
}
