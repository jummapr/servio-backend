import 'reflect-metadata';
import { describe, expect, it } from '@jest/globals';
import { LedgerService, LedgerType, TxnDirection } from './ledger.service';
import { ConflictError, NotFoundError } from '../common/errors';
import { DrizzleService } from '../db/drizzle.service';

/**
 * A minimal in-memory fake of the Drizzle transaction surface LedgerService
 * touches: select-from-where-limit, for('update'), update-set-where,
 * insert-values. Transactions run the closure with the same fake db.
 */
class FakeDb {
  wallet = {
    id: 'w1',
    ownerType: 'worker',
    ownerId: 'u1',
    balancePaisa: 10000,
    lockedPaisa: 0,
  };
  entries: Array<Record<string, unknown>> = [];

  transaction = async <T>(fn: (tx: FakeDb) => Promise<T>): Promise<T> =>
    fn(this);

  select = () => ({
    from: () => ({
      where: () => ({
        for: () => ({ limit: () => Promise.resolve([this.wallet]) }),
        limit: () => Promise.resolve([this.wallet]),
      }),
    }),
  });

  update = () => ({
    set: (v: Record<string, unknown>) => ({
      where: () => {
        this.wallet = { ...this.wallet, ...v };
        return Promise.resolve();
      },
    }),
  });

  insert = () => ({
    values: (v: Record<string, unknown>) => {
      this.entries.push(v);
      return Promise.resolve();
    },
  });
}

function makeLedger(fake: FakeDb) {
  const drizzle = { get: () => fake } as unknown as DrizzleService;
  return new LedgerService(drizzle);
}

describe('LedgerService', () => {
  it('credits and records the balance-after snapshot', async () => {
    const fake = new FakeDb();
    const out = await makeLedger(fake).apply({
      walletId: 'w1',
      type: LedgerType.JOB_CREDIT,
      direction: TxnDirection.CREDIT,
      amountPaisa: 2500,
    });
    expect(out.balanceAfterPaisa).toBe(12500);
    expect(fake.wallet.balancePaisa).toBe(12500);
    expect(fake.entries[0]).toMatchObject({
      type: 'job_credit',
      direction: 'credit',
      amountPaisa: 2500,
      balanceAfterPaisa: 12500,
    });
  });

  it('debits below zero are rejected', async () => {
    const fake = new FakeDb();
    await expect(
      makeLedger(fake).apply({
        walletId: 'w1',
        type: LedgerType.PAYOUT,
        direction: TxnDirection.DEBIT,
        amountPaisa: 999999,
      }),
    ).rejects.toBeInstanceOf(ConflictError);
    // balance unchanged after the failed debit
    expect(fake.wallet.balancePaisa).toBe(10000);
  });

  it('rejects a missing wallet', async () => {
    const fake = new FakeDb();
    fake.select = () => ({
      from: () => ({
        where: () => ({
          for: () => ({ limit: () => Promise.resolve([]) }),
          limit: () => Promise.resolve([]),
        }),
      }),
    });
    await expect(
      makeLedger(fake).apply({
        walletId: 'nope',
        type: LedgerType.ADJUSTMENT,
        direction: TxnDirection.CREDIT,
        amountPaisa: 100,
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});
