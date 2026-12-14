import 'reflect-metadata';

/**
 * Booking advance math (the ₹149 rule).
 *
 * The advance is money the customer already paid towards the job, so it is
 * deducted from the worker's quote:
 *
 *   quote ₹800 + advance ₹149  →  amount due ₹651
 *
 * If the quote is smaller than the advance, only the quote is consumed and
 * the remainder is returned to the customer's wallet (`excessPaisa`).
 */
export interface BookingDeduction {
  /** Full agreed job value (the worker's quote). */
  jobTotalPaisa: number;
  /** Advance applied to this job (never more than the job total). */
  bookingCreditPaisa: number;
  /** What the customer still owes now. */
  amountDuePaisa: number;
  /** Advance left over when the quote is below the fee (wallet refund). */
  excessBookingPaisa: number;
}

export function computeBookingDeduction(
  jobTotalPaisa: number,
  bookingAmountPaisa = 0,
): BookingDeduction {
  const total = Math.max(0, Math.round(jobTotalPaisa));
  const advance = Math.max(0, Math.round(bookingAmountPaisa));
  const bookingCreditPaisa = Math.min(total, advance);
  return {
    jobTotalPaisa: total,
    bookingCreditPaisa,
    amountDuePaisa: total - bookingCreditPaisa,
    excessBookingPaisa: advance - bookingCreditPaisa,
  };
}

export const BookingStatus = {
  PENDING: 'pending',
  PAID: 'paid',
  APPLIED: 'applied',
  SETTLED: 'settled',
  FORFEITED: 'forfeited',
  REFUNDED: 'refunded',
  /** Cancelled before start: the advance moved into the customer wallet. */
  CREDITED: 'credited',
  FAILED: 'failed',
} as const;

export type BookingStatus = (typeof BookingStatus)[keyof typeof BookingStatus];
