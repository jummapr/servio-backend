import 'reflect-metadata';
import { Injectable } from '@nestjs/common';
import { and, count, countDistinct, desc, eq, gte, sum } from 'drizzle-orm';
import { DrizzleService } from '../db/drizzle.service';
import { LedgerService, TxnDirection, type LedgerType } from './ledger.service';
import { WalletLotsService } from './wallet-lots.service';
import { ledgerEntries, workers } from '../db/index';

/**
 * P05 — the wallet surface for apps.
 *
 * `balance` is always the live sum (read straight from the wallet row which is
 * kept in lockstep with the ledger). `withdrawablePaisa` is the part that can
 * still be refunded to the original payment method, derived from funding lots.
 * All mutation goes through LedgerService (append-only).
 */
@Injectable()
export class WalletService {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly ledger: LedgerService,
    private readonly lots: WalletLotsService,
  ) {}

  private db() {
    return this.drizzle.get();
  }

  /** Worker wallet summary + recent ledger. */
  async workerWallet(workerUserId: string) {
    const wallet = await this.ledger.getWalletForUser(workerUserId, 'worker');
    const base = await this.summary(wallet, 'worker', false);
    const [worker] = await this.db()
      .select({ jobsCompleted: workers.jobsCompleted })
      .from(workers)
      .where(eq(workers.userId, workerUserId))
      .limit(1);
    let thisWeekEarnedPaisa = 0;
    let thisWeekJobs = 0;
    if (wallet) {
      const [week] = await this.db()
        .select({
          earned: sum(ledgerEntries.amountPaisa),
          jobs: countDistinct(ledgerEntries.jobId),
        })
        .from(ledgerEntries)
        .where(
          and(
            eq(ledgerEntries.walletId, wallet.id),
            eq(ledgerEntries.type, 'job_credit'),
            eq(ledgerEntries.direction, TxnDirection.CREDIT),
            gte(ledgerEntries.createdAt, startOfWeek(new Date())),
          ),
        );
      thisWeekEarnedPaisa = Number(week?.earned ?? 0);
      thisWeekJobs = Number(week?.jobs ?? 0);
    }
    return {
      ...base,
      availablePaisa: Math.max(
        0,
        Number(base.balancePaisa) - Number(base.lockedPaisa),
      ),
      stats: {
        thisWeekEarnedPaisa,
        thisWeekJobs,
        averagePerJobPaisa:
          thisWeekJobs > 0
            ? Math.round(thisWeekEarnedPaisa / thisWeekJobs)
            : 0,
        completedJobs: worker?.jobsCompleted ?? 0,
      },
    };
  }

  /** Customer wallet summary (booking credits, top-ups, refunds). */
  async customerWallet(userId: string) {
    const wallet = await this.ledger.getWalletForUser(userId, 'customer');
    return this.summary(wallet, 'customer', true);
  }

  /** The wallet that matches the authenticated role. */
  async walletForRole(userId: string, role?: string | null) {
    if (role === 'worker') return this.workerWallet(userId);
    return this.customerWallet(userId);
  }

  /**
   * The wallet for an explicit owner type. Apps that know which side they
   * are (customer app vs worker app) pin this instead of trusting the
   * account's single role — an account registered as a worker keeps its
   * customer wallet for top-ups and booking credits.
   */
  async walletForOwnerType(userId: string, ownerType: 'customer' | 'worker') {
    return ownerType === 'worker'
      ? this.workerWallet(userId)
      : this.customerWallet(userId);
  }

  private async summary(
    wallet: Awaited<ReturnType<LedgerService['getWalletForUser']>>,
    ownerType: 'worker' | 'customer',
    withWithdrawable: boolean,
  ) {
    if (!wallet) {
      return {
        ownerType,
        balancePaisa: 0,
        lockedPaisa: 0,
        ...(withWithdrawable ? { withdrawablePaisa: 0, currency: 'INR' } : {}),
        ledger: [],
      };
    }
    const entries = await this.ledger.history(wallet.id, 20);
    return {
      ownerType,
      balancePaisa: Number(wallet.balancePaisa),
      lockedPaisa: Number(wallet.lockedPaisa),
      ...(withWithdrawable
        ? {
            withdrawablePaisa: await this.lots.getWithdrawablePaisa(wallet.id),
            currency: 'INR',
          }
        : {}),
      ledger: entries.map((entry) => this.ledgerView(entry)),
    };
  }

  /** One page of the append-only ledger (newest first). */
  async historyPage(
    userId: string,
    ownerType: 'worker' | 'customer',
    page = 1,
    limit = 20,
  ) {
    const safePage = Math.max(1, Math.trunc(page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Math.trunc(limit) || 20));
    const wallet = await this.ledger.getWalletForUser(userId, ownerType);
    if (!wallet) {
      return {
        data: [],
        pagination: {
          page: safePage,
          limit: safeLimit,
          total: 0,
          totalPages: 0,
          hasNext: false,
        },
      };
    }
    const [totalRow] = await this.db()
      .select({ value: count() })
      .from(ledgerEntries)
      .where(eq(ledgerEntries.walletId, wallet.id));
    const total = Number(totalRow?.value ?? 0);
    const rows = await this.db()
      .select()
      .from(ledgerEntries)
      .where(eq(ledgerEntries.walletId, wallet.id))
      .orderBy(desc(ledgerEntries.createdAt))
      .limit(safeLimit)
      .offset((safePage - 1) * safeLimit);

    return {
      data: rows.map((entry) => this.ledgerView(entry)),
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        totalPages: Math.ceil(total / safeLimit),
        hasNext: safePage * safeLimit < total,
      },
    };
  }

  private ledgerView(entry: typeof ledgerEntries.$inferSelect) {
    return {
      id: entry.id,
      type: entry.type,
      direction: entry.direction,
      amountPaisa: Number(entry.amountPaisa),
      balanceAfterPaisa: Number(entry.balanceAfterPaisa),
      referenceId: entry.referenceId,
      jobId: entry.jobId,
      metadata: entry.metadata ?? {},
      createdAt: entry.createdAt,
    };
  }

  /** Credit a wallet (e.g. refund to customer). */
  async credit(input: {
    walletId: string;
    type: LedgerType;
    amountPaisa: number;
    referenceId?: string;
    jobId?: string;
    metadata?: Record<string, unknown>;
  }) {
    return this.ledger.apply({
      walletId: input.walletId,
      type: input.type,
      direction: TxnDirection.CREDIT,
      amountPaisa: input.amountPaisa,
      referenceId: input.referenceId,
      jobId: input.jobId,
      metadata: input.metadata,
    });
  }

  /** Debit a wallet (e.g. payout). */
  async debit(input: {
    walletId: string;
    type: LedgerType;
    amountPaisa: number;
    referenceId?: string;
    jobId?: string;
    metadata?: Record<string, unknown>;
  }) {
    return this.ledger.apply({
      walletId: input.walletId,
      type: input.type,
      direction: TxnDirection.DEBIT,
      amountPaisa: input.amountPaisa,
      referenceId: input.referenceId,
      jobId: input.jobId,
      metadata: input.metadata,
    });
  }
}

/** Monday 00:00 UTC — the "this week" window the wallet summary reports. */
function startOfWeek(now: Date): Date {
  const start = new Date(now);
  start.setUTCHours(0, 0, 0, 0);
  const daysSinceMonday = (start.getUTCDay() + 6) % 7;
  start.setUTCDate(start.getUTCDate() - daysSinceMonday);
  return start;
}
