import 'reflect-metadata';
import { Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { DrizzleService } from '../db/drizzle.service';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import {
  payments,
  jobs,
  workers,
  workerDues,
  bookingPayments,
} from '../db/index';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnprocessableError,
} from '../common/errors';
import { NotificationsService } from '../notifications/notifications.service';
import { CommissionService } from './commission.service';
import { FlagGuardService } from '../admin/flag-guard.service';
import {
  LedgerService,
  TxnDirection,
  LedgerType,
} from '../wallet/ledger.service';
import { PAYMENT_PROVIDER } from './payment-provider.interface';
import type { PaymentProvider } from './payment-provider.interface';
import { BookingsService } from '../bookings/bookings.service';
import {
  computeBookingDeduction,
  type BookingDeduction,
} from '../bookings/booking-math';
import { WalletLotsService } from '../wallet/wallet-lots.service';
import { WalletTopupsService } from '../wallet/wallet-topups.service';
import { WalletWithdrawalsService } from '../wallet/wallet-withdrawals.service';

type Db = NodePgDatabase<typeof schema>;

/**
 * P02/P03/P08 — the payment lifecycle.
 *
 * online: create order → customer pays → webhook (or local capture) verifies
 *   → commission snapshot → worker wallet credit (amount - commission),
 *   job.paymentMethod=online, payment.status=paid.
 * offline: worker marks "paid direct" (cash/UPI) → commission recorded as
 *   pending in worker_due; worker must clear it (P06) before the next accept.
 * refund (P08): full/partial via gateway → customer wallet credit + payment
 *   status=refunded.
 */
@Injectable()
export class PaymentsService {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly commission: CommissionService,
    private readonly ledger: LedgerService,
    private readonly notifications: NotificationsService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly flagGuard: FlagGuardService,
    private readonly bookings: BookingsService,
    private readonly lots: WalletLotsService,
    private readonly walletTopups: WalletTopupsService,
    private readonly walletWithdrawals: WalletWithdrawalsService,
  ) {}

  private db(): Db {
    return this.drizzle.get();
  }

  /** P02 — create a Razorpay (or local) order for a completed job. */
  async createOnlinePayment(
    customerUserId: string,
    jobId: string,
    idempotencyKey?: string,
  ) {
    await this.flagGuard.assertOn('payments_enabled');
    return this.db().transaction(async (tx) => {
      const [job] = await tx
        .select()
        .from(jobs)
        .where(eq(jobs.id, jobId))
        .for('update')
        .limit(1);
      if (!job || job.customerId !== customerUserId) {
        throw new NotFoundError('Job not found');
      }
      if (job.status !== 'completed') {
        throw new ConflictError(
          `Only completed jobs can be paid (status=${job.status})`,
        );
      }
      const amount = job.quotePaisa ?? job.labourPaisa ?? 0;
      if (amount <= 0)
        throw new UnprocessableError('Job has no payable amount');

      // The ₹149 advance is held against this job's request. Deduct it from
      // the quote: ₹800 quote − ₹149 advance = ₹651 due now.
      const booking = await this.bookings.getForRequestWithinTx(
        tx,
        job.requestId,
        true,
      );
      // A forfeited/refunded advance must never be credited again.
      const bookingPaisa =
        booking &&
        (booking.status === 'applied' || booking.status === 'settled')
          ? Number(booking.amountPaisa)
          : 0;
      const deduction = computeBookingDeduction(amount, bookingPaisa);

      // Idempotent: one payment row per job.
      let payment = await tx
        .select()
        .from(payments)
        .where(eq(payments.jobId, job.id))
        .limit(1)
        .then((rows) => rows[0] ?? null);
      if (payment) {
        if (payment.status === 'paid')
          throw new ConflictError('Job already paid');
        const [synced] = await tx
          .update(payments)
          .set({
            amountPaisa: amount,
            bookingPaymentId: bookingPaisa > 0 ? (booking?.id ?? null) : null,
            bookingCreditPaisa: deduction.bookingCreditPaisa,
            amountDuePaisa: deduction.amountDuePaisa,
          })
          .where(eq(payments.id, payment.id))
          .returning();
        payment = synced ?? payment;
        return this.onlinePaymentView(payment, deduction);
      }

      const breakdown = await this.commission.compute(job.serviceId, amount);
      const order =
        deduction.amountDuePaisa > 0
          ? await this.provider.createOrder({
              amountPaisa: deduction.amountDuePaisa,
              currency: 'INR',
              referenceId: `job-${job.id}`,
              note: `Balance after ₹${(deduction.bookingCreditPaisa / 100).toFixed(2)} booking advance`,
            })
          : null;
      const rows = await tx
        .insert(payments)
        .values({
          jobId: job.id,
          amountPaisa: amount,
          bookingPaymentId: bookingPaisa > 0 ? (booking?.id ?? null) : null,
          bookingCreditPaisa: deduction.bookingCreditPaisa,
          amountDuePaisa: deduction.amountDuePaisa,
          commissionPct: breakdown.commissionPct,
          commissionPaisa: breakdown.commissionPaisa,
          method: 'online',
          status: 'pending',
          gateway: order?.gateway ?? 'none',
          gatewayOrderId: order?.gatewayOrderId ?? null,
          idempotencyKey: idempotencyKey ?? `pay-${job.id}`,
        })
        .returning();
      payment = rows[0]!;

      // The advance alone covers the whole quote → no checkout needed.
      if (deduction.amountDuePaisa === 0) {
        const settled = await this.finalizeOnlinePayment(tx, job, payment, {
          gatewayPaymentId: `booking_advance_${payment.id.slice(0, 8)}`,
        });
        return this.onlinePaymentView(settled, deduction);
      }

      return this.onlinePaymentView(
        payment,
        deduction,
        (order as { razorpayOrderId?: string } | null)?.razorpayOrderId,
      );
    });
  }

  /** Client-facing view of an online payment (advance already deducted). */
  private onlinePaymentView(
    payment: typeof payments.$inferSelect,
    deduction: BookingDeduction,
    razorpayOrderId?: string,
  ) {
    const due = Number(payment.amountDuePaisa ?? deduction.amountDuePaisa);
    return {
      paymentId: payment.id,
      status: payment.status,
      gatewayOrderId: payment.gatewayOrderId,
      razorpayOrderId,
      /** What the gateway charges now (0 when fully covered by the advance). */
      amountPaisa: due,
      amountDuePaisa: due,
      /** The worker's full agreed price. */
      jobTotalPaisa: Number(payment.amountPaisa),
      /** The ₹149 already paid, deducted from the quote. */
      bookingCreditPaisa: Number(payment.bookingCreditPaisa),
    };
  }

  /**
   * P02 — pay the completed job's balance from the customer wallet.
   *
   * The wallet debit and the job settlement happen in one transaction, so a
   * failure cannot leave the customer charged without the job being paid.
   * The ₹149 advance is still consumed by `finalizeOnlinePayment`, and the
   * worker is credited the full quote minus commission.
   */
  async payWithWallet(customerUserId: string, jobId: string) {
    await this.flagGuard.assertOn('payments_enabled');
    // A dismissed online checkout leaves its order `pending` with a live
    // Razorpay id. Resolve it with the gateway before debiting the wallet so an
    // abandoned order never blocks the wallet (and a real one is never charged
    // twice).
    await this.settleAbandonedOnlineOrder(customerUserId, jobId);
    return this.db().transaction(async (tx) => {
      const [job] = await tx
        .select()
        .from(jobs)
        .where(eq(jobs.id, jobId))
        .for('update')
        .limit(1);
      if (!job || job.customerId !== customerUserId) {
        throw new NotFoundError('Job not found');
      }
      if (job.status !== 'completed') {
        throw new ConflictError(
          `Only completed jobs can be paid (status=${job.status})`,
        );
      }
      const amount = job.quotePaisa ?? job.labourPaisa ?? 0;
      if (amount <= 0) {
        throw new UnprocessableError('Job has no payable amount');
      }

      const booking = await this.bookings.getForRequestWithinTx(
        tx,
        job.requestId,
        true,
      );
      const bookingPaisa =
        booking &&
        (booking.status === 'applied' || booking.status === 'settled')
          ? Number(booking.amountPaisa)
          : 0;
      const deduction = computeBookingDeduction(amount, bookingPaisa);

      let payment = await tx
        .select()
        .from(payments)
        .where(eq(payments.jobId, job.id))
        .limit(1)
        .then((rows) => rows[0] ?? null);
      if (payment?.status === 'paid') {
        return {
          paymentId: payment.id,
          status: 'paid' as const,
          idempotent: true,
          amountPaisa: 0,
          bookingCreditPaisa: Number(payment.bookingCreditPaisa),
        };
      }

      // `settleAbandonedOnlineOrder` already reconciled any pending Razorpay
      // order above: a captured one is now `paid` (returned earlier), and an
      // uncaptured one was abandoned, so the wallet may take over this row.
      const breakdown = await this.commission.compute(job.serviceId, amount);
      if (deduction.amountDuePaisa === 0) {
        if (!payment) {
          const [created] = await tx
            .insert(payments)
            .values({
              jobId: job.id,
              amountPaisa: amount,
              bookingPaymentId: bookingPaisa > 0 ? (booking?.id ?? null) : null,
              bookingCreditPaisa: deduction.bookingCreditPaisa,
              amountDuePaisa: 0,
              commissionPct: breakdown.commissionPct,
              commissionPaisa: breakdown.commissionPaisa,
              method: 'online',
              status: 'pending',
              gateway: 'none',
              idempotencyKey: `pay-wallet-${job.id}`,
            })
            .returning();
          payment = created!;
        }
        const settled = await this.finalizeOnlinePayment(tx, job, payment, {
          gatewayPaymentId: `booking_advance_${payment.id.slice(0, 8)}`,
        });
        return {
          paymentId: settled.id,
          status: 'paid' as const,
          idempotent: false,
          amountPaisa: 0,
          bookingCreditPaisa: Number(settled.bookingCreditPaisa),
        };
      }

      if (!payment) {
        const [created] = await tx
          .insert(payments)
          .values({
            jobId: job.id,
            amountPaisa: amount,
            bookingPaymentId: bookingPaisa > 0 ? (booking?.id ?? null) : null,
            bookingCreditPaisa: deduction.bookingCreditPaisa,
            amountDuePaisa: deduction.amountDuePaisa,
            commissionPct: breakdown.commissionPct,
            commissionPaisa: breakdown.commissionPaisa,
            method: 'wallet',
            status: 'pending',
            gateway: 'wallet',
            idempotencyKey: `pay-wallet-${job.id}`,
          })
          .returning();
        payment = created!;
      } else {
        const [synced] = await tx
          .update(payments)
          .set({
            amountPaisa: amount,
            bookingPaymentId: bookingPaisa > 0 ? (booking?.id ?? null) : null,
            bookingCreditPaisa: deduction.bookingCreditPaisa,
            amountDuePaisa: deduction.amountDuePaisa,
            commissionPct: breakdown.commissionPct,
            commissionPaisa: breakdown.commissionPaisa,
            method: 'wallet',
            gateway: 'wallet',
            gatewayOrderId: null,
          })
          .where(eq(payments.id, payment.id))
          .returning();
        payment = synced ?? payment;
      }

      const wallet = await this.ledger.getOrCreateWalletWithinTx(
        tx,
        'customer',
        customerUserId,
      );
      if (!wallet) throw new NotFoundError('Wallet not found');
      await this.lots.spendWithinTx(tx, {
        walletId: wallet.id,
        amountPaisa: deduction.amountDuePaisa,
        referenceType: 'job',
        referenceId: payment.id,
        ledgerType: LedgerType.JOB_PAYMENT,
        metadata: { jobId: job.id },
      });

      const gatewayPaymentId = `wallet_${payment.id}`;
      const [walletPayment] = await tx
        .update(payments)
        .set({ gatewayPaymentId })
        .where(eq(payments.id, payment.id))
        .returning();

      const settled = await this.finalizeOnlinePayment(
        tx,
        job,
        walletPayment ?? payment,
        { gatewayPaymentId },
      );
      return {
        paymentId: settled.id,
        status: 'paid' as const,
        idempotent: false,
        amountPaisa: deduction.amountDuePaisa,
        bookingCreditPaisa: Number(settled.bookingCreditPaisa),
      };
    });
  }

  /**
   * Resolve a pending Razorpay order left behind by a dismissed checkout before
   * the customer pays from wallet.
   *
   * Creating the online order writes a `pending` row before the checkout sheet
   * opens, and closing the sheet does not cancel it — so without this the row is
   * stuck `pending` forever and every wallet attempt is refused. Ask the gateway
   * whether it was actually captured: if so settle it (the customer already
   * paid), otherwise the order was abandoned and the wallet may supersede it.
   * Other failures (lookup unavailable, bad signature, amount mismatch) still
   * propagate so the wallet can never double-charge.
   */
  private async settleAbandonedOnlineOrder(
    customerUserId: string,
    jobId: string,
  ) {
    const payment = await this.db()
      .select()
      .from(payments)
      .where(eq(payments.jobId, jobId))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    if (
      payment?.status !== 'pending' ||
      payment.gateway !== 'razorpay' ||
      !payment.gatewayOrderId
    ) {
      return;
    }

    try {
      await this.confirmRazorpay(customerUserId, jobId);
    } catch (err) {
      // `Razorpay has not captured this payment yet` — the earlier checkout was
      // never completed, so it is safe for the wallet to settle the job.
      if (!(err instanceof ConflictError)) throw err;
    }
  }

  /**
   * P02 — capture a payment: marks it paid, credits the worker wallet
   * (amount - commission) and flips the job's paymentMethod. Called either by
   * the verified webhook or, for the local provider, directly after create.
   */
  async capturePayment(input: {
    paymentId?: string;
    jobId?: string;
    gatewayOrderId?: string;
    gatewayPaymentId: string;
    signature?: string;
    /** S-H8: actor user id for authz — caller must be customer of the job. Webhooks pass undefined (system). */
    actorUserId?: string;
  }) {
    return this.db().transaction(async (tx) => {
      const payment = input.paymentId
        ? await tx
            .select()
            .from(payments)
            .where(eq(payments.id, input.paymentId))
            .limit(1)
            .then((r) => r[0] ?? null)
        : input.jobId
          ? await tx
              .select()
              .from(payments)
              .where(eq(payments.jobId, input.jobId))
              .limit(1)
              .then((r) => r[0] ?? null)
          : input.gatewayOrderId
            ? await tx
                .select()
                .from(payments)
                .where(eq(payments.gatewayOrderId, input.gatewayOrderId))
                .limit(1)
                .then((r) => r[0] ?? null)
            : null;
      if (!payment) throw new NotFoundError('Payment not found');

      const [job] = await tx
        .select()
        .from(jobs)
        .where(eq(jobs.id, payment.jobId))
        .limit(1);
      if (!job) throw new NotFoundError('Job not found');

      // S-H8: authz — only the customer who owns the job may capture/confirm
      // the payment. Webhooks (system) pass no actorUserId and skip this check.
      if (input.actorUserId && job.customerId !== input.actorUserId) {
        throw new ForbiddenError('Not authorized to capture this payment');
      }

      if (payment.status === 'paid')
        return { paymentId: payment.id, status: 'paid', idempotent: true };

      // Local provider → mark paid immediately. Real Razorpay → verify via
      // signature in the webhook handler before calling this.
      let gatewayPaymentId = input.gatewayPaymentId;
      if (payment.gateway === 'local') {
        const result = await this.provider.verifyPayment({
          gatewayOrderId: payment.gatewayOrderId!,
          gatewayPaymentId:
            input.gatewayPaymentId || `pay_local_${payment.id.slice(0, 8)}`,
        });
        if (result.status !== 'paid')
          throw new ConflictError('Payment not captured');
        gatewayPaymentId = result.gatewayPaymentId;
      } else if (!gatewayPaymentId) {
        throw new ConflictError(
          'Razorpay capture needs gatewayPaymentId (webhook)',
        );
      }

      const settledPayment = await this.finalizeOnlinePayment(
        tx,
        job,
        payment,
        { gatewayPaymentId },
      );
      return {
        paymentId: settledPayment.id,
        status: 'paid',
        idempotent: false,
        amountDuePaisa: Number(settledPayment.amountDuePaisa ?? 0),
        bookingCreditPaisa: Number(settledPayment.bookingCreditPaisa),
      };
    });
  }

  /**
   * Shared online settlement: marks paid, consumes the booking advance,
   * returns any overpaid advance to the customer wallet, and credits the
   * worker on the FULL quote (the advance is part of the service value).
   */
  private async finalizeOnlinePayment(
    tx: Parameters<Parameters<Db['transaction']>[0]>[0],
    job: typeof jobs.$inferSelect,
    payment: typeof payments.$inferSelect,
    input: { gatewayPaymentId: string },
  ): Promise<typeof payments.$inferSelect> {
    if (payment.status === 'paid') return payment;

    const [paid] = await tx
      .update(payments)
      .set({
        status: 'paid',
        gatewayPaymentId: input.gatewayPaymentId,
        paidAt: new Date(),
      })
      .where(eq(payments.id, payment.id))
      .returning();
    const settledPayment = paid ?? payment;

    // Consume the ₹149 advance; if the quote was below it, credit the excess.
    const excess = await this.bookings.settleWithinTx(tx, {
      bookingPaymentId: settledPayment.bookingPaymentId,
      jobId: job.id,
      creditPaisa: Number(settledPayment.bookingCreditPaisa),
    });
    await this.creditBookingExcess(tx, job, settledPayment, excess);

    // Credit worker wallet: full quote - commission (docs/04 §5).
    const worker = await tx
      .select()
      .from(workers)
      .where(eq(workers.id, job.workerId))
      .limit(1)
      .then((r) => r[0]);
    if (!worker) throw new NotFoundError('Worker not found');
    const wallet = await this.ledger.getOrCreateWallet('worker', worker.userId);
    if (!wallet) throw new NotFoundError('Wallet not found');
    const workerPaisa =
      Number(settledPayment.amountPaisa) -
      Number(settledPayment.commissionPaisa);
    if (workerPaisa > 0) {
      await this.ledger.applyWithinTx(tx, {
        walletId: wallet.id,
        type: LedgerType.JOB_CREDIT,
        direction: TxnDirection.CREDIT,
        amountPaisa: workerPaisa,
        referenceId: settledPayment.id,
        jobId: job.id,
        metadata: {
          method: 'online',
          commissionPaisa: settledPayment.commissionPaisa,
          bookingCreditPaisa: settledPayment.bookingCreditPaisa,
        },
      });
    }

    const paymentMethod =
      settledPayment.method === 'wallet' ? 'wallet' : 'online';
    await tx.update(jobs).set({ paymentMethod }).where(eq(jobs.id, job.id));

    await this.notifications.create({
      userId: worker.userId,
      type: 'payment_received',
      title: `Payment received ₹${(workerPaisa / 100).toFixed(2)}`,
      body:
        paymentMethod === 'wallet'
          ? 'Wallet payment settled — commission deducted.'
          : 'Online payment settled — commission deducted.',
      data: { jobId: job.id, amountPaisa: workerPaisa, method: paymentMethod },
    });
    await this.notifications.create({
      userId: job.customerId,
      type: 'payment_success',
      title: `Payment of ₹${(Number(settledPayment.amountPaisa) / 100).toFixed(2)} settled`,
      body:
        Number(settledPayment.bookingCreditPaisa) > 0
          ? `₹${(Number(settledPayment.bookingCreditPaisa) / 100).toFixed(2)} of your booking advance was adjusted.`
          : 'Your online payment went through.',
      data: {
        jobId: job.id,
        bookingCreditPaisa: Number(settledPayment.bookingCreditPaisa),
      },
    });

    return settledPayment;
  }

  /** Returns the overpaid advance (quote < advance) to the customer wallet. */
  private async creditBookingExcess(
    tx: Parameters<Parameters<Db['transaction']>[0]>[0],
    job: typeof jobs.$inferSelect,
    payment: typeof payments.$inferSelect,
    excessPaisa: number,
  ): Promise<void> {
    if (excessPaisa <= 0) return;
    const wallet = await this.ledger.getOrCreateWalletWithinTx(
      tx,
      'customer',
      job.customerId,
    );
    if (!wallet) return;

    const booking = payment.bookingPaymentId
      ? await tx
          .select()
          .from(bookingPayments)
          .where(eq(bookingPayments.id, payment.bookingPaymentId))
          .limit(1)
          .then((rows) => rows[0] ?? null)
      : null;

    // A wallet-funded advance should give the excess back by restoring the
    // exact lots that paid for it, keeping those original payments refundable.
    if (booking?.gateway === 'wallet') {
      const spend = await this.lots.getSpendForReferenceWithinTx(
        tx,
        'booking',
        booking.id,
      );
      if (spend) {
        await this.lots.reverseSpendWithinTx(tx, {
          spendId: spend.id,
          amountPaisa: excessPaisa,
          reason: 'booking_advance_excess',
        });
        await this.notifications.create({
          userId: job.customerId,
          type: 'booking_excess_refund',
          title: `₹${(excessPaisa / 100).toFixed(2)} advance returned to wallet`,
          body: 'Your quote was below the booking advance — the difference is back in your wallet.',
          data: { jobId: job.id, amountPaisa: excessPaisa },
        });
        return;
      }
    }

    await this.ledger.applyWithinTx(tx, {
      walletId: wallet.id,
      type: LedgerType.REFUND,
      direction: TxnDirection.CREDIT,
      amountPaisa: excessPaisa,
      referenceId: payment.id,
      jobId: job.id,
      metadata: { reason: 'booking_advance_excess' },
    });
    // The excess is usable but not refundable: the advance's captured payment
    // has already been accounted for in `refunded_paisa` below.
    await this.lots.createFundingWithinTx(tx, {
      walletId: wallet.id,
      source: 'booking_excess',
      sourceId: payment.bookingPaymentId,
      gateway: 'none',
      amountPaisa: excessPaisa,
      metadata: { jobId: job.id, paymentId: payment.id },
    });
    // Track it on the booking row too, so a later admin refund never returns
    // the same paise twice.
    if (payment.bookingPaymentId) {
      await tx
        .update(bookingPayments)
        .set({
          refundedPaisa: sql`${bookingPayments.refundedPaisa} + ${excessPaisa}`,
        })
        .where(eq(bookingPayments.id, payment.bookingPaymentId));
    }
    await this.notifications.create({
      userId: job.customerId,
      type: 'booking_excess_refund',
      title: `₹${(excessPaisa / 100).toFixed(2)} advance returned to wallet`,
      body: 'Your quote was below the booking advance — the difference is in your wallet.',
      data: { jobId: job.id, amountPaisa: excessPaisa },
    });
  }

  /**
   * Settle a job payment from the checkout result the app just received.
   *
   * Verifying Razorpay's signature (`order_id|payment_id`, HMAC with the key
   * secret) is proof of capture, so the job is settled immediately instead of
   * waiting for the dashboard-configured webhook. With no proof (a retry after
   * the app was killed), the gateway is asked directly.
   */
  async confirmRazorpay(
    customerUserId: string,
    jobId: string,
    input?: { razorpayPaymentId?: string; razorpaySignature?: string },
  ) {
    const payment = await this.db()
      .select()
      .from(payments)
      .where(eq(payments.jobId, jobId))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    if (!payment) throw new NotFoundError('Payment not found');

    const [job] = await this.db()
      .select()
      .from(jobs)
      .where(eq(jobs.id, jobId))
      .limit(1);
    if (!job) throw new NotFoundError('Job not found');
    if (job.customerId !== customerUserId) {
      throw new ForbiddenError('Not authorized to capture this payment');
    }

    if (payment.status === 'paid') {
      return { paymentId: payment.id, status: 'paid', idempotent: true };
    }
    if (payment.status !== 'pending') {
      throw new ConflictError(`Payment is ${payment.status}`);
    }
    if (payment.gateway !== 'razorpay' || !payment.gatewayOrderId) {
      throw new ConflictError('Payment was not created with Razorpay');
    }

    const expectedPaisa = Number(payment.amountDuePaisa ?? 0);
    const paymentId = input?.razorpayPaymentId;
    let gatewayPaymentId: string;

    if (paymentId && input?.razorpaySignature) {
      if (!this.provider.verifyPaymentSignature) {
        throw new UnprocessableError(
          'Payment signature verification is not configured',
        );
      }
      const valid = this.provider.verifyPaymentSignature({
        gatewayOrderId: payment.gatewayOrderId,
        gatewayPaymentId: paymentId,
        signature: input.razorpaySignature,
      });
      if (!valid) {
        throw new UnprocessableError('Invalid Razorpay payment signature');
      }
      gatewayPaymentId = paymentId;
    } else {
      if (!this.provider.fetchCapturedPayment) {
        throw new UnprocessableError(
          'Gateway payment lookup is not configured',
        );
      }
      const captured = await this.provider.fetchCapturedPayment(
        payment.gatewayOrderId,
      );
      if (!captured) {
        throw new ConflictError('Razorpay has not captured this payment yet');
      }
      if (expectedPaisa > 0 && captured.amountPaisa !== expectedPaisa) {
        throw new UnprocessableError(
          'Captured amount does not match the amount due',
        );
      }
      gatewayPaymentId = captured.gatewayPaymentId;
    }

    return this.capturePayment({
      paymentId: payment.id,
      gatewayPaymentId,
      actorUserId: customerUserId,
    });
  }

  /** P02 — webhook entry (real gateway): verify signature then capture. */
  async handleWebhook(payload: unknown, signature: string) {
    // For Razorpay: `payload` is the raw body string (exact bytes from req.rawBody).
    const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
    const provider = this.provider as unknown as {
      verifyWebhookSignature?: (p: string, s: string) => boolean;
    };
    // S-C3: webhook MUST be signature-verified. Local provider does not support
    // webhooks — reject forged calls that would otherwise credit wallets for free.
    if (!provider.verifyWebhookSignature) {
      throw new UnprocessableError(
        'Webhook verification not configured for this provider',
      );
    }
    if (!signature) {
      throw new UnprocessableError('Missing webhook signature');
    }
    const ok = provider.verifyWebhookSignature(raw, signature);
    if (!ok) throw new UnprocessableError('Invalid webhook signature');
    const body =
      typeof payload === 'string'
        ? (JSON.parse(payload) as Record<string, unknown>)
        : payload;

    // Refund events carry no payment entity. Reconcile pending withdrawal
    // refunds before the payment branch below rejects the payload.
    const refundEntity = (
      body as {
        payload?: { refund?: { entity?: Record<string, unknown> } };
      }
    ).payload?.refund?.entity;
    const refundId = (refundEntity as { id?: string } | undefined)?.id;
    if (refundId) {
      const event = String((body as { event?: string }).event ?? '');
      const status = event.includes('failed')
        ? 'failed'
        : event.includes('processed')
          ? 'processed'
          : null;
      if (status) {
        return this.walletWithdrawals.handleRefundWebhook(refundId, status);
      }
      return { refundId, status: 'ignored' };
    }

    const entity = (
      body as {
        payload?: { payment?: { entity?: Record<string, unknown> } };
      }
    ).payload?.payment?.entity;
    const paymentId = (entity as { id?: string } | undefined)?.id;
    const orderId = (entity as { order_id?: string } | undefined)?.order_id;
    if (!paymentId) throw new UnprocessableError('Webhook missing payment id');

    // Our own order tables share the order id namespace — route by order id
    // before looking for a job payment, otherwise a booking/top-up capture
    // would 404.
    if (orderId) {
      const booking = await this.bookings.findByGatewayOrderId(orderId);
      if (booking) {
        return this.bookings.captureFromGateway(orderId, paymentId);
      }
      const topup = await this.walletTopups.findByGatewayOrderId(orderId);
      if (topup) {
        return this.walletTopups.captureFromGateway(orderId, paymentId);
      }
    }

    return this.capturePayment({
      gatewayOrderId: orderId,
      gatewayPaymentId: paymentId,
    });
  }

  /** P03 — offline marker: "paid direct" → commission recorded as pending dues. */
  async markOffline(customerUserId: string, jobId: string) {
    await this.flagGuard.assertOn('payments_enabled');
    return this.db().transaction(async (tx) => {
      const [job] = await tx
        .select()
        .from(jobs)
        .where(eq(jobs.id, jobId))
        .for('update')
        .limit(1);
      if (!job || job.customerId !== customerUserId)
        throw new NotFoundError('Job not found');
      if (job.status !== 'completed')
        throw new ConflictError(`Only completed jobs can be marked offline`);
      const amount = job.quotePaisa ?? job.labourPaisa ?? 0;
      if (amount <= 0)
        throw new UnprocessableError('Job has no payable amount');
      const breakdown = await this.commission.compute(job.serviceId, amount);

      // Cash/UPI paid direct to the worker is the quote MINUS the advance.
      const booking = await this.bookings.getForRequestWithinTx(
        tx,
        job.requestId,
        true,
      );
      // A forfeited/refunded advance must never be credited again.
      const bookingPaisa =
        booking &&
        (booking.status === 'applied' || booking.status === 'settled')
          ? Number(booking.amountPaisa)
          : 0;
      const deduction = computeBookingDeduction(amount, bookingPaisa);

      // One payment row per job (`payments.job_id` is unique). If the customer
      // started an online checkout and abandoned it, that pending row is still
      // present — reuse it instead of inserting a second row, which would blow
      // the unique constraint. A job that is already paid is final.
      const existing = await tx
        .select()
        .from(payments)
        .where(eq(payments.jobId, job.id))
        .limit(1)
        .then((r) => r[0] ?? null);
      if (existing && existing.status === 'paid') {
        if (existing.method === 'offline')
          return { id: existing.id, status: existing.status };
        throw new ConflictError('Job already paid');
      }

      const values = {
        amountPaisa: amount,
        bookingPaymentId: bookingPaisa > 0 ? (booking?.id ?? null) : null,
        bookingCreditPaisa: deduction.bookingCreditPaisa,
        amountDuePaisa: deduction.amountDuePaisa,
        commissionPct: breakdown.commissionPct,
        commissionPaisa: breakdown.commissionPaisa,
        method: 'offline' as const,
        status: 'paid' as const,
        gateway: 'none',
        paidAt: new Date(),
      };
      const [payment] = existing
        ? await tx
            .update(payments)
            .set({
              ...values,
              // The abandoned online order no longer applies.
              gatewayOrderId: null,
              gatewayPaymentId: null,
            })
            .where(eq(payments.id, existing.id))
            .returning()
        : await tx
            .insert(payments)
            .values({ jobId: job.id, ...values })
            .returning();
      if (!payment) throw new Error('payment write failed');

      // Consume the advance; refund any excess when the quote < ₹149.
      const excess = await this.bookings.settleWithinTx(tx, {
        bookingPaymentId: payment.bookingPaymentId,
        jobId: job.id,
        creditPaisa: Number(payment.bookingCreditPaisa),
      });
      await this.creditBookingExcess(tx, job, payment, excess);

      const worker = await tx
        .select()
        .from(workers)
        .where(eq(workers.id, job.workerId))
        .limit(1)
        .then((r) => r[0]);
      if (!worker) throw new NotFoundError('Worker not found');

      // The worker received `amountDuePaisa` in cash. They are owed the full
      // quote minus commission, so the platform settles the difference:
      //   * positive → worker wallet credit (their share of the ₹149 advance)
      //   * negative → the worker still owes commission → pending dues
      const directPaidPaisa = Number(
        payment.amountDuePaisa ?? deduction.amountDuePaisa,
      );
      const deltaPaisa = amount - breakdown.commissionPaisa - directPaidPaisa;

      if (deltaPaisa > 0) {
        const wallet = await this.ledger.getOrCreateWallet(
          'worker',
          worker.userId,
        );
        if (wallet) {
          await this.ledger.applyWithinTx(tx, {
            walletId: wallet.id,
            type: LedgerType.JOB_CREDIT,
            direction: TxnDirection.CREDIT,
            amountPaisa: deltaPaisa,
            referenceId: payment.id,
            jobId: job.id,
            metadata: {
              method: 'offline',
              source: 'booking_advance',
              directPaidPaisa,
            },
          });
        }
      } else if (deltaPaisa < 0) {
        const duesPaisa = -deltaPaisa;
        await tx
          .insert(workerDues)
          .values({ workerId: worker.id, duesPaisa })
          .onConflictDoUpdate({
            target: workerDues.workerId,
            set: {
              duesPaisa: sql`${workerDues.duesPaisa} + ${duesPaisa}`,
              updatedAt: new Date(),
            },
          });
      }

      await tx
        .update(jobs)
        .set({ paymentMethod: 'offline' })
        .where(eq(jobs.id, job.id));

      if (deltaPaisa < 0) {
        await this.notifications.create({
          userId: worker.userId,
          type: 'commission_dues',
          title: `Pending commission ₹${(-deltaPaisa / 100).toFixed(2)}`,
          body: 'Offline job recorded — clear dues before your next job.',
          data: { jobId: job.id, commissionPaisa: -deltaPaisa },
        });
      } else if (deltaPaisa > 0) {
        await this.notifications.create({
          userId: worker.userId,
          type: 'payment_received',
          title: `₹${(deltaPaisa / 100).toFixed(2)} credited from the booking advance`,
          body: 'The customer paid the rest in cash; your advance share is in your wallet.',
          data: { jobId: job.id, amountPaisa: deltaPaisa },
        });
      }

      return {
        id: payment.id,
        status: 'paid',
        method: 'offline',
        duesPaisa: deltaPaisa < 0 ? -deltaPaisa : 0,
        walletCreditPaisa: deltaPaisa > 0 ? deltaPaisa : 0,
        bookingCreditPaisa: Number(payment.bookingCreditPaisa),
        amountDuePaisa: directPaidPaisa,
        jobTotalPaisa: amount,
      };
    });
  }

  /**
   * P08 — refund (full/partial) to the customer wallet.
   *
   * A job can be funded by two different sources: the ₹149 advance and the
   * final payment. Each portion is refunded where it came from:
   * - wallet-funded portions reverse their spend (restoring the original lots)
   * - gateway-funded portions issue a Razorpay/source refund and credit the
   *   wallet
   *
   * The customer wallet always ends up with exactly `amount`; no portion is
   * credited twice.
   */
  async refund(
    adminUserId: string,
    jobId: string,
    input: { amountPaisa?: number; reason?: string },
  ) {
    return this.db().transaction(async (tx) => {
      const [payment] = await tx
        .select()
        .from(payments)
        .where(eq(payments.jobId, jobId))
        .for('update')
        .limit(1);
      if (!payment) throw new NotFoundError('Payment not found');
      if (payment.status !== 'paid')
        throw new ConflictError('Only paid payments can be refunded');
      // Offline jobs were paid direct to the worker; wallet-paid jobs are
      // refundable back into the wallet.
      if (payment.method !== 'online' && payment.method !== 'wallet') {
        throw new UnprocessableError(
          'Only online or wallet payments can be refunded',
        );
      }

      const paidTotal = Number(payment.amountPaisa);
      const requested = input.amountPaisa ?? paidTotal;
      if (!Number.isInteger(requested) || requested <= 0) {
        throw new UnprocessableError(
          'Refund amountPaisa must be a positive integer (paise)',
        );
      }
      const amount = Math.min(requested, paidTotal);
      const [job] = await tx
        .select()
        .from(jobs)
        .where(eq(jobs.id, jobId))
        .limit(1);
      if (!job) throw new NotFoundError('Job not found');

      const finalCollected = Number(
        payment.amountDuePaisa ?? payment.amountPaisa,
      );
      let remaining = amount;
      let gatewayRefundId: string | null = null;
      let gatewayCreditPaisa = 0;

      // 1. The final payment first.
      if (remaining > 0 && finalCollected > 0) {
        const portion = Math.min(remaining, finalCollected);
        if (payment.gateway === 'wallet') {
          const spend = await this.lots.getSpendForReferenceWithinTx(
            tx,
            'job',
            payment.id,
          );
          if (!spend) {
            throw new ConflictError(
              'The wallet spend for this job is missing — contact support',
            );
          }
          const reversed = await this.lots.reverseSpendWithinTx(tx, {
            spendId: spend.id,
            amountPaisa: portion,
            reason: 'admin_refund',
          });
          if (reversed < portion) {
            throw new UnprocessableError(
              'Wallet refund exceeds the amount still held for this job',
            );
          }
        } else if (
          payment.gateway === 'local' ||
          payment.gateway === 'razorpay'
        ) {
          if (payment.gateway === 'razorpay' && !payment.gatewayPaymentId) {
            throw new UnprocessableError(
              'Final payment has no gateway payment id to refund',
            );
          }
          const result = await this.provider.refund({
            gatewayPaymentId: payment.gatewayPaymentId ?? `local_${payment.id}`,
            amountPaisa: portion,
            referenceId: `job-${jobId}`,
          });
          gatewayRefundId = result.gatewayRefundId;
          gatewayCreditPaisa += portion;
        } else if (portion > 0) {
          throw new UnprocessableError(
            'Final payment has no refundable source',
          );
        }
        remaining -= portion;
      }

      // 2. The booking advance portion.
      if (remaining > 0) {
        if (!payment.bookingPaymentId) {
          throw new UnprocessableError(
            'Refund exceeds the amount collected for this job',
          );
        }
        const [booking] = await tx
          .select()
          .from(bookingPayments)
          .where(eq(bookingPayments.id, payment.bookingPaymentId))
          .for('update')
          .limit(1);
        if (!booking) throw new NotFoundError('Booking payment not found');
        const alreadyRefunded = Number(booking.refundedPaisa);
        const portion = Math.min(
          remaining,
          Number(payment.bookingCreditPaisa),
          Math.max(0, Number(booking.amountPaisa) - alreadyRefunded),
        );
        if (portion <= 0) {
          throw new UnprocessableError(
            'Refund exceeds the amount collected for this job',
          );
        }

        if (booking.gateway === 'wallet') {
          const spend = await this.lots.getSpendForReferenceWithinTx(
            tx,
            'booking',
            booking.id,
          );
          if (!spend) {
            throw new ConflictError(
              'The wallet spend for this booking is missing — contact support',
            );
          }
          const reversed = await this.lots.reverseSpendWithinTx(tx, {
            spendId: spend.id,
            amountPaisa: portion,
            reason: 'admin_refund',
          });
          if (reversed < portion) {
            throw new UnprocessableError(
              'Wallet refund exceeds the amount still held for this booking',
            );
          }
        } else if (
          booking.gateway === 'local' ||
          (booking.gateway === 'razorpay' && booking.gatewayPaymentId)
        ) {
          const result = await this.provider.refund({
            gatewayPaymentId:
              booking.gatewayPaymentId ??
              booking.gatewayOrderId ??
              `local_${booking.id}`,
            amountPaisa: portion,
            referenceId: `booking-${booking.id}`,
          });
          gatewayRefundId = result.gatewayRefundId;
          gatewayCreditPaisa += portion;
        } else {
          throw new UnprocessableError(
            'Booking advance has no refundable source',
          );
        }

        const refundedPaisa = alreadyRefunded + portion;
        await tx
          .update(bookingPayments)
          .set({
            refundedPaisa,
            gatewayRefundId: gatewayRefundId ?? booking.gatewayRefundId,
            status:
              refundedPaisa >= Number(booking.amountPaisa)
                ? 'refunded'
                : booking.status,
          })
          .where(eq(bookingPayments.id, booking.id));
        remaining -= portion;
      }

      if (remaining > 0) {
        throw new UnprocessableError(
          'Refund exceeds the amount collected for this job',
        );
      }

      // Wallet-funded portions were credited by their spend reversal. Only the
      // gateway-funded portions still need a wallet credit.
      if (gatewayCreditPaisa > 0) {
        const customerWallet = await this.ledger.getOrCreateWalletWithinTx(
          tx,
          'customer',
          job.customerId,
        );
        if (!customerWallet) {
          throw new NotFoundError('Customer wallet not found');
        }
        await this.ledger.applyWithinTx(tx, {
          walletId: customerWallet.id,
          type: LedgerType.REFUND,
          direction: TxnDirection.CREDIT,
          amountPaisa: gatewayCreditPaisa,
          referenceId: payment.id,
          jobId: job.id,
          metadata: {
            reason: input.reason ?? null,
            admin: adminUserId,
            refundedPaisa: amount,
            gatewayRefundedPaisa: gatewayCreditPaisa,
            paidTotalPaisa: paidTotal,
            isPartial: amount < paidTotal,
          },
        });
      }

      await tx
        .update(payments)
        .set({
          status: 'refunded',
          gatewayRefundId,
          refundedAt: new Date(),
        })
        .where(eq(payments.id, payment.id));

      return {
        paymentId: payment.id,
        status: 'refunded',
        amountPaisa: amount,
        walletCredited: amount,
        isPartial: amount < paidTotal,
      };
    });
  }
}
