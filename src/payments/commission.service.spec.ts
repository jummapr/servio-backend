import 'reflect-metadata';
import { describe, expect, it } from '@jest/globals';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import { CommissionService } from './commission.service';
import { DrizzleService } from '../db/drizzle.service';

function makeCommission(pct: number | null) {
  const db = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () =>
            Promise.resolve([{ commissionPct: pct }]) as Promise<
              Array<{ commissionPct: number | null }>
            >,
        }),
      }),
    }),
  } as unknown as NodePgDatabase<typeof schema>;
  const drizzle = { get: () => db } as unknown as DrizzleService;
  return new CommissionService(drizzle);
}

describe('CommissionService', () => {
  it('computes 10% commission and worker share', async () => {
    const out = await makeCommission(10).compute('svc', 45000);
    expect(out).toEqual({
      commissionPct: 10,
      commissionPaisa: 4500,
      workerPaisa: 40500,
    });
  });

  it('rounds half-paisa up', async () => {
    const out = await makeCommission(10).compute('svc', 45005);
    expect(out.commissionPaisa).toBe(4501);
    expect(out.workerPaisa).toBe(40504);
  });

  it('defaults to 10% when the service has no commission set', async () => {
    const out = await makeCommission(null).compute('svc', 10000);
    expect(out.commissionPaisa).toBe(1000);
  });

  it('handles 0% commission (worker keeps everything)', async () => {
    const out = await makeCommission(0).compute('svc', 50000);
    expect(out.commissionPaisa).toBe(0);
    expect(out.workerPaisa).toBe(50000);
  });
});
