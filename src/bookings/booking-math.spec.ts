import 'reflect-metadata';
import { describe, expect, it } from '@jest/globals';
import { computeBookingDeduction } from './booking-math';

describe('computeBookingDeduction', () => {
  it('deducts the ₹149 advance from an ₹800 quote', () => {
    expect(computeBookingDeduction(80000, 14900)).toEqual({
      jobTotalPaisa: 80000,
      bookingCreditPaisa: 14900,
      amountDuePaisa: 65100,
      excessBookingPaisa: 0,
    });
  });

  it('leaves the full quote due when there is no advance', () => {
    expect(computeBookingDeduction(45000, 0)).toEqual({
      jobTotalPaisa: 45000,
      bookingCreditPaisa: 0,
      amountDuePaisa: 45000,
      excessBookingPaisa: 0,
    });
  });

  it('zeroes the amount due when the quote equals the advance', () => {
    expect(computeBookingDeduction(14900, 14900)).toEqual({
      jobTotalPaisa: 14900,
      bookingCreditPaisa: 14900,
      amountDuePaisa: 0,
      excessBookingPaisa: 0,
    });
  });

  it('returns the overpaid advance when the quote is below ₹149', () => {
    expect(computeBookingDeduction(10000, 14900)).toEqual({
      jobTotalPaisa: 10000,
      bookingCreditPaisa: 10000,
      amountDuePaisa: 0,
      excessBookingPaisa: 4900,
    });
  });

  it('never returns negative amounts', () => {
    expect(computeBookingDeduction(-500, -100)).toEqual({
      jobTotalPaisa: 0,
      bookingCreditPaisa: 0,
      amountDuePaisa: 0,
      excessBookingPaisa: 0,
    });
  });
});
