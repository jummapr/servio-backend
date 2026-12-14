import 'reflect-metadata';
import { Injectable } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { DrizzleService } from '../db/drizzle.service';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import {
  payouts,
  wallets,
  workers,
  workerDues,
  payoutBanks,
} from '../db/index';
import {
  ConflictError,
  NotFoundError,
  UnprocessableError,
} from '../common/errors';
import { NotificationsService } from '../notifications/notifications.service';
import {
  LedgerService,
  LedgerType,
  TxnDirection,
} from '../wallet/ledger.service';

type Db = NodePgDatabase<typeof schema>;

/**
 * P07 — payouts: worker requests → admin approves → processed.
 *
 * The requested amount is LOCKED in the worker's wallet (so it can't be
 * double-spent on another payout); processing debits it and clears the lock.
 * P06 — clearing pending commission dues credits... actually debits the
 * worker's wallet (funds collected by platform) and zeroes `worker_due`.
 */
@Injectable()
export class PayoutsService {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly ledger: LedgerService,
    private readonly notifications: NotificationsService,
  ) {}

  private db(): Db {
    return this.drizzle.get();
  }

  /** P07 — the worker's payout history, newest first. */
  async listForWorker(workerUserId: string) {
    const [worker] = await this.db()
      .select({ id: workers.id })
      .from(workers)
      .where(eq(workers.userId, workerUserId))
      .limit(1);
    if (!worker) throw new NotFoundError('Worker not found');
    return this.db()
      .select()
      .from(payouts)
      .where(eq(payouts.workerId, worker.id))
      .orderBy(desc(payouts.createdAt))
      .limit(50);
  }

  /** P07 — worker requests a payout of `amountPaisa` to their bank. */
  async requestPayout(workerUserId: string, amountPaisa: number) {
    return this.db().transaction(async (tx) => {
      const [worker] = await tx
        .select()
        .from(workers)
        .where(eq(workers.userId, workerUserId))
        .limit(1);
      if (!worker) throw new NotFoundError('Worker not found');

      const [bank] = await tx
        .select()
        .from(payoutBanks)
        .where(eq(payoutBanks.workerId, worker.id))
        .limit(1);
      if (!bank)
        throw new UnprocessableError('Add a verified bank account first');

      const wallet = await tx
        .select()
        .from(wallets)
        .where(
          and(
            eq(wallets.ownerType, 'worker'),
            eq(wallets.ownerId, workerUserId),
          ),
        )
        .limit(1)
        .then((r) => r[0] ?? null);
      if (!wallet) throw new NotFoundError('Wallet not found');

      const avail = Number(wallet.balancePaisa) - Number(wallet.lockedPaisa);
      if (amountPaisa > avail) {
        throw new UnprocessableError(
          `Available balance ₹${(avail / 100).toFixed(2)} is less than requested ₹${(amountPaisa / 100).toFixed(2)}`,
        );
      }

      // Lock the amount in flight.
      await tx
        .update(wallets)
        .set({ lockedPaisa: Number(wallet.lockedPaisa) + amountPaisa })
        .where(eq(wallets.id, wallet.id));

      const [payout] = await tx
        .insert(payouts)
        .values({
          workerId: worker.id,
          walletId: wallet.id,
          amountPaisa,
          status: 'requested',
          bankAccountId: bank.id,
        })
        .returning();
      if (!payout) throw new Error('payout insert failed');

      await this.notifications.create({
        userId: workerUserId,
        type: 'payout_requested',
        title: `Payout ₹${(amountPaisa / 100).toFixed(2)} requested`,
        body: 'Awaiting admin approval.',
        data: { payoutId: payout.id },
      });

      return { payoutId: payout.id, status: 'requested', amountPaisa };
    });
  }

  /** P07 — admin approves a requested payout (it becomes payable). */
  async approvePayout(adminUserId: string, payoutId: string) {
    return this.db().transaction(async (tx) => {
      const [payout] = await tx
        .select()
        .from(payouts)
        .where(eq(payouts.id, payoutId))
        .for('update')
        .limit(1);
      if (!payout) throw new NotFoundError('Payout not found');
      if (payout.status !== 'requested')
        throw new ConflictError(`Payout is already ${payout.status}`);

      await tx
        .update(payouts)
        .set({ status: 'approved', approvedAt: new Date() })
        .where(eq(payouts.id, payout.id));
      void adminUserId;

      const [worker] = await tx
        .select()
        .from(workers)
        .where(eq(workers.id, payout.workerId))
        .limit(1);
      if (worker) {
        await this.notifications.create({
          userId: worker.userId,
          type: 'payout_approved',
          title: `Payout ₹${(payout.amountPaisa / 100).toFixed(2)} approved`,
          body: 'Processing shortly.',
          data: { payoutId: payout.id },
        });
      }
      return { payoutId: payout.id, status: 'approved' };
    });
  }

  /** P07 — process an approved payout: debit wallet + clear the lock. */
  async processPayout(payoutId: string) {
    return this.db().transaction(async (tx) => {
      const [payout] = await tx
        .select()
        .from(payouts)
        .where(eq(payouts.id, payoutId))
        .for('update')
        .limit(1);
      if (!payout) throw new NotFoundError('Payout not found');
      if (payout.status !== 'approved')
        throw new ConflictError(`Payout is ${payout.status} — cannot process`);

      const [wallet] = await tx
        .select()
        .from(wallets)
        .where(eq(wallets.id, payout.walletId))
        .for('update')
        .limit(1);
      if (!wallet) throw new NotFoundError('Wallet not found');

      if (Number(wallet.balancePaisa) < payout.amountPaisa) {
        // Flip to failed and release the lock.
        await tx
          .update(payouts)
          .set({ status: 'failed' })
          .where(eq(payouts.id, payout.id));
        await tx
          .update(wallets)
          .set({
            lockedPaisa: Math.max(
              0,
              Number(wallet.lockedPaisa) - payout.amountPaisa,
            ),
          })
          .where(eq(wallets.id, wallet.id));
        throw new ConflictError(
          'Insufficient balance — payout failed, lock released',
        );
      }

      await this.ledger.applyWithinTx(tx, {
        walletId: wallet.id,
        type: LedgerType.PAYOUT,
        direction: TxnDirection.DEBIT,
        amountPaisa: payout.amountPaisa,
        referenceId: payout.id,
        metadata: { payoutId: payout.id },
      });
      await tx
        .update(wallets)
        .set({
          lockedPaisa: Math.max(
            0,
            Number(wallet.lockedPaisa) - payout.amountPaisa,
          ),
        })
        .where(eq(wallets.id, wallet.id));
      await tx
        .update(payouts)
        .set({ status: 'processed', processedAt: new Date() })
        .where(eq(payouts.id, payout.id));

      const [worker] = await tx
        .select()
        .from(workers)
        .where(eq(workers.id, payout.workerId))
        .limit(1);
      if (worker) {
        await this.notifications.create({
          userId: worker.userId,
          type: 'payout_processed',
          title: `Payout ₹${(payout.amountPaisa / 100).toFixed(2)} paid out`,
          body: 'Transferred to your bank account.',
          data: { payoutId: payout.id },
        });
      }
      return { payoutId: payout.id, status: 'processed' };
    });
  }

  // ------------------------------------------------------------------
  // P06 — dues
  // ------------------------------------------------------------------
  /** P06 — clear the worker's pending commission dues from their wallet. */
  async clearDues(workerUserId: string) {
    return this.db().transaction(async (tx) => {
      const [worker] = await tx
        .select()
        .from(workers)
        .where(eq(workers.userId, workerUserId))
        .limit(1);
      if (!worker) throw new NotFoundError('Worker not found');

      const [due] = await tx
        .select()
        .from(workerDues)
        .where(eq(workerDues.workerId, worker.id))
        .for('update')
        .limit(1);
      if (!due || due.duesPaisa <= 0)
        throw new ConflictError('No pending dues to clear');

      const wallet = await this.ledger.getOrCreateWallet(
        'worker',
        workerUserId,
      );
      if (!wallet) throw new NotFoundError('Wallet not found');
      const [w] = await tx
        .select()
        .from(wallets)
        .where(eq(wallets.id, wallet.id))
        .for('update')
        .limit(1);

      if (Number(w?.balancePaisa ?? 0) < due.duesPaisa) {
        throw new ConflictError(
          'Insufficient wallet balance to clear dues — top up first',
        );
      }

      await this.ledger.applyWithinTx(tx, {
        walletId: wallet.id,
        type: LedgerType.COMMISSION_CLEARED,
        direction: TxnDirection.DEBIT,
        amountPaisa: due.duesPaisa,
        referenceId: due.id,
        metadata: { source: 'wallet' },
      });
      await tx
        .update(workerDues)
        .set({ duesPaisa: 0, updatedAt: new Date() })
        .where(eq(workerDues.id, due.id));

      await this.notifications.create({
        userId: workerUserId,
        type: 'dues_cleared',
        title: 'Commission dues cleared',
        body: 'You can accept new jobs again.',
        data: {},
      });

      return { clearedPaisa: due.duesPaisa, duesPaisa: 0 };
    });
  }

  /** Current dues for a worker (0 when no row). */
  async getDues(workerUserId: string) {
    const [worker] = await this.db()
      .select()
      .from(workers)
      .where(eq(workers.userId, workerUserId))
      .limit(1);
    if (!worker) throw new NotFoundError('Worker not found');
    const [due] = await this.db()
      .select()
      .from(workerDues)
      .where(eq(workerDues.workerId, worker.id))
      .limit(1);
    return { duesPaisa: due?.duesPaisa ?? 0 };
  }
}

/**
 * P06 — clears dues when the worker's wallet contains funds (the documented
 * UPI-link flow in Phase 5 is replaced by an in-app wallet debit; the Razorpay
 * UPI collection link can be layered on PaymentProvider later).
 */
