import 'reflect-metadata';
import { describe, expect, it } from '@jest/globals';
import {
  planSpend,
  planWithdrawal,
  type FundingLotSnapshot,
} from './wallet-lots.service';
import { UnprocessableError } from '../common/errors';

function lot(
  id: string,
  amountPaisa: number,
  overrides: Partial<FundingLotSnapshot> = {},
): FundingLotSnapshot {
  return {
    id,
    gateway: 'razorpay',
    gatewayPaymentId: `pay_${id}`,
    amountPaisa,
    consumedPaisa: 0,
    refundedPaisa: 0,
    createdAt: new Date(2026, 0, Number(id) || 1),
    ...overrides,
  };
}

describe('wallet lot planning', () => {
  it('spends FIFO across lots', () => {
    const lots = [lot('1', 10000), lot('2', 5000)];
    expect(planSpend(lots, 12000)).toEqual([
      { fundingId: '1', amountPaisa: 10000 },
      { fundingId: '2', amountPaisa: 2000 },
    ]);
  });

  it('respects already-consumed and refunded portions', () => {
    const lots = [
      lot('1', 10000, { consumedPaisa: 4000 }),
      lot('2', 5000, { refundedPaisa: 1000 }),
    ];
    expect(planSpend(lots, 9000)).toEqual([
      { fundingId: '1', amountPaisa: 6000 },
      { fundingId: '2', amountPaisa: 3000 },
    ]);
  });

  it('returns null when lots cannot cover the amount', () => {
    expect(planSpend([lot('1', 5000)], 5001)).toBeNull();
  });

  it('withdraws only from refundable lots', () => {
    const lots = [
      lot('1', 5000, { gateway: 'none', gatewayPaymentId: null }),
      lot('2', 5000),
      lot('3', 5000, { gateway: 'none', gatewayPaymentId: null }),
    ];
    expect(planWithdrawal(lots, 4000)).toEqual([
      { fundingId: '2', amountPaisa: 4000 },
    ]);
    expect(planWithdrawal(lots, 5001)).toBeNull();
  });

  it('withdraws a partial amount from one lot', () => {
    expect(planWithdrawal([lot('1', 14900)], 4900)).toEqual([
      { fundingId: '1', amountPaisa: 4900 },
    ]);
  });

  it('rejects non-positive amounts', () => {
    expect(() => planSpend([lot('1', 1000)], 0)).toThrow(UnprocessableError);
    expect(() => planWithdrawal([lot('1', 1000)], -1)).toThrow(
      UnprocessableError,
    );
  });
});
