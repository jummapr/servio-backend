import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import { bookingPayments } from '../db/index';
import { DrizzleService } from '../db/drizzle.service';
import { CONFIG } from '../config/config.module';
import type { AppConfig } from '../config/config';
import { PAYMENT_PROVIDER } from '../payments/payment-provider.interface';
import type { PaymentProvider } from '../payments/payment-provider.interface';
import { NotificationsService } from '../notifications/notifications.service';
import { FlagGuardService } from '../admin/flag-guard.service';
import {
  ConflictError,
  NotFoundError,
  UnprocessableError,
} from '../common/errors';
import {
  LedgerService,
  LedgerType,
  TxnDirection,
} from '../wallet/ledger.service';
import { WalletLotsService } from '../wallet/wallet-lots.service';
import { BookingStatus } from './booking-math';

type Db = NodePgDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Booking advance lifecycle (the mandatory ₹149).
 *
 *   pending  → order created, not paid yet
 *   paid     → money received, not attached to a request
 *   applied  → attached to a `searching` request (held as an advance)
 *   settled  → the completed job consumed the advance
 *   forfeited→ cancelled after the job started; non-refundable
 *
 * Only `paid` bookings can be claimed by a request, and only once. A request
 * that expires with no worker, or any cancellation before the worker verifies
 * the start OTP, releases the advance back to `paid` so the customer can book
 * again without paying twice.
 */
@Injectable()
export class BookingsService {
  constructor(
    private readonly drizzle: DrizzleService,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly notifications: NotificationsService,
    private readonly flagGuard: FlagGuardService,
    private readonly ledger: LedgerService,
    private readonly lots: WalletLotsService,
  ) {}

  private db(): Db {
    return this.drizzle.get();
  }

  get feePaisa(): number {
    return this.config.bookingFeePaisa;
  }

  /** The customer's current booking state — the app calls this on launch. */
  async status(userId: string) {
    const rows = await this.db()
      .select()
      .from(bookingPayments)
      .where(eq(bookingPayments.customerId, userId))
      .orderBy(desc(bookingPayments.createdAt))
      .limit(20);
    return {
      feePaisa: this.feePaisa,
      reusable:
        rows.find((r) => r.status === BookingStatus.PAID && !r.requestId) ??
        null,
      bookings: rows,
    };
  }

  async listForCustomer(userId: string) {
    return this.db()
      .select()
      .from(bookingPayments)
      .where(eq(bookingPayments.customerId, userId))
      .orderBy(desc(bookingPayments.createdAt))
      .limit(50);
  }

  async getForCustomer(userId: string, bookingId: string) {
    const row = await this.db()
      .select()
      .from(bookingPayments)
      .where(
        and(
          eq(bookingPayments.id, bookingId),
          eq(bookingPayments.customerId, userId),
        ),
      )
      .limit(1)
      .then((rows) => rows[0] ?? null);
    if (!row) throw new NotFoundError('Booking payment not found');
    return row;
  }

  /** P07-style admin listing. */
  async listAll(status?: string) {
    const q = this.db().select().from(bookingPayments);
    if (status) {
      return q
        .where(eq(bookingPayments.status, status))
        .orderBy(desc(bookingPayments.createdAt))
        .limit(200);
    }
    return q.orderBy(desc(bookingPayments.createdAt)).limit(200);
  }

  async findByGatewayOrderId(gatewayOrderId: string) {
    return this.db()
      .select()
      .from(bookingPayments)
      .where(eq(bookingPayments.gatewayOrderId, gatewayOrderId))
      .limit(1)
      .then((rows) => rows[0] ?? null);
  }

  /**
   * Create the booking payment + gateway order.
   *
   * Deliberately reuses an existing unpaid `pending` order or an already
   * `paid` advance, so tapping "Book" twice never charges ₹149 twice.
   */
  async createPayment(userId: string, idempotencyKey?: string) {
    await this.flagGuard.assertOn('payments_enabled');
    await this.flagGuard.assertOn('booking_fee_enabled');

    if (idempotencyKey) {
      const existing = await this.db()
        .select()
        .from(bookingPayments)
        .where(eq(bookingPayments.idempotencyKey, idempotencyKey))
        .limit(1)
        .then((rows) => rows[0] ?? null);
      if (existing) {
        if (existing.customerId !== userId) {
          throw new NotFoundError('Booking payment not found');
        }
        return this.paymentResponse(existing);
      }
    }

    // A paid-but-unused advance is reusable; a pending order can be resumed.
    const reusable = await this.db()
      .select()
      .from(bookingPayments)
      .where(
        and(
          eq(bookingPayments.customerId, userId),
          isNull(bookingPayments.requestId),
          eq(bookingPayments.status, BookingStatus.PAID),
        ),
      )
      .orderBy(desc(bookingPayments.createdAt))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    if (reusable) return this.paymentResponse(reusable);

    const pending = await this.db()
      .select()
      .from(bookingPayments)
      .where(
        and(
          eq(bookingPayments.customerId, userId),
          isNull(bookingPayments.requestId),
          eq(bookingPayments.status, BookingStatus.PENDING),
        ),
      )
      .orderBy(desc(bookingPayments.createdAt))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    if (pending) {
      // A previous checkout may have succeeded without the server hearing
      // about it (no webhook configured / app killed). Reconcile before
      // handing the same order back, so the retry never charges twice.
      const settled = await this.reconcileIfCaptured(pending);
      return this.paymentResponse(settled);
    }

    const amountPaisa = this.feePaisa;
    const referenceId = `booking-${randomUUID()}`;
    const order = await this.provider.createOrder({
      amountPaisa,
      currency: 'INR',
      referenceId,
      note: 'SERVIO booking advance (adjusted against the final quote)',
    });

    try {
      const [row] = await this.db()
        .insert(bookingPayments)
        .values({
          customerId: userId,
          amountPaisa,
          status: BookingStatus.PENDING,
          gateway: order.gateway,
          gatewayOrderId: order.gatewayOrderId,
          idempotencyKey: idempotencyKey ?? `booking-${randomUUID()}`,
        })
        .returning();
      if (!row) throw new Error('failed to create booking payment');
      return this.paymentResponse(row, order.razorpayOrderId);
    } catch (err) {
      // A concurrent retry with the same idempotency key won the insert.
      if (idempotencyKey) {
        const existing = await this.db()
          .select()
          .from(bookingPayments)
          .where(eq(bookingPayments.idempotencyKey, idempotencyKey))
          .limit(1)
          .then((rows) => rows[0] ?? null);
        if (existing && existing.customerId === userId) {
          return this.paymentResponse(existing);
        }
      }
      throw err;
    }
  }

  /**
   * Pay the advance from the customer wallet.
   *
   * A reusable `paid` advance is returned untouched. A pending gateway order is
   * never silently replaced: the customer must finish or abandon that checkout
   * first, so the platform cannot be charged twice.
   */
  async createPaymentFromWallet(userId: string, idempotencyKey?: string) {
    await this.flagGuard.assertOn('payments_enabled');
    await this.flagGuard.assertOn('booking_fee_enabled');

    if (idempotencyKey) {
      const existing = await this.db()
        .select()
        .from(bookingPayments)
        .where(eq(bookingPayments.idempotencyKey, idempotencyKey))
        .limit(1)
        .then((rows) => rows[0] ?? null);
      if (existing) {
        if (existing.customerId !== userId) {
          throw new NotFoundError('Booking payment not found');
        }
        return this.paymentResponse(existing);
      }
    }

    const reusable = await this.db()
      .select()
      .from(bookingPayments)
      .where(
        and(
          eq(bookingPayments.customerId, userId),
          isNull(bookingPayments.requestId),
          eq(bookingPayments.status, BookingStatus.PAID),
        ),
      )
      .orderBy(desc(bookingPayments.createdAt))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    if (reusable) return this.paymentResponse(reusable);

    const pending = await this.db()
      .select()
      .from(bookingPayments)
      .where(
        and(
          eq(bookingPayments.customerId, userId),
          isNull(bookingPayments.requestId),
          eq(bookingPayments.status, BookingStatus.PENDING),
        ),
      )
      .orderBy(desc(bookingPayments.createdAt))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    if (pending) {
      // A dismissed online checkout leaves its advance `pending` with a live
      // order id. Resolve it with the gateway before refusing the wallet: a
      // captured one is settled (the customer already paid), an uncaptured one
      // was abandoned and is released so the wallet can take over.
      const settled = await this.settleAbandonedOnlineOrder(pending);
      if (settled.status === BookingStatus.PAID) {
        return this.paymentResponse(settled);
      }
    }

    const amountPaisa = this.feePaisa;
    const bookingId = randomUUID();
    let row: typeof bookingPayments.$inferSelect;
    try {
      row = await this.db().transaction(async (tx) => {
        const wallet = await this.ledger.getOrCreateWalletWithinTx(
          tx,
          'customer',
          userId,
        );
        if (!wallet) throw new NotFoundError('Wallet not found');

        await this.lots.spendWithinTx(tx, {
          walletId: wallet.id,
          amountPaisa,
          referenceType: 'booking',
          referenceId: bookingId,
          ledgerType: LedgerType.BOOKING_PAYMENT,
          metadata: { bookingId },
        });

        const [created] = await tx
          .insert(bookingPayments)
          .values({
            id: bookingId,
            customerId: userId,
            amountPaisa,
            status: BookingStatus.PAID,
            gateway: 'wallet',
            gatewayPaymentId: `wallet_${bookingId}`,
            idempotencyKey: idempotencyKey ?? `booking-wallet-${bookingId}`,
            paidAt: new Date(),
          })
          .returning();
        if (!created) throw new Error('failed to create wallet booking');
        return created;
      });
    } catch (err) {
      if (idempotencyKey) {
        const existing = await this.db()
          .select()
          .from(bookingPayments)
          .where(eq(bookingPayments.idempotencyKey, idempotencyKey))
          .limit(1)
          .then((rows) => rows[0] ?? null);
        if (existing && existing.customerId === userId) {
          return this.paymentResponse(existing);
        }
      }
      throw err;
    }

    // The advance is already paid; a notification failure must not turn it into
    // an error response.
    await this.notifications
      .create({
        userId,
        type: 'booking_fee_paid',
        title: `Booking advance ₹${(amountPaisa / 100).toFixed(2)} paid`,
        body: 'Paid from your wallet — deducted from your final quote.',
        data: { bookingId: row.id, amountPaisa, method: 'wallet' },
      })
      .catch(() => undefined);

    return this.paymentResponse(row);
  }

  /** Local/demo capture (real Razorpay captures via the signed webhook). */
  async confirm(userId: string, bookingId: string) {
    return this.db().transaction(async (tx) => {
      const row = await this.lockById(tx, bookingId);
      if (row.customerId !== userId) {
        throw new NotFoundError('Booking payment not found');
      }
      if (row.status === BookingStatus.PAID) {
        return { bookingId: row.id, status: row.status, idempotent: true };
      }
      if (row.status !== BookingStatus.PENDING) {
        throw new ConflictError(`Booking payment is ${row.status}`);
      }
      if (row.gateway !== 'local') {
        throw new ConflictError(
          row.gateway === 'wallet'
            ? 'Wallet booking payments are already settled'
            : 'Razorpay booking payments are captured by the signed webhook',
        );
      }
      const result = await this.provider.verifyPayment({
        gatewayOrderId: row.gatewayOrderId!,
        gatewayPaymentId: `booking_local_${row.id.slice(0, 8)}`,
      });
      if (result.status !== 'paid') {
        throw new ConflictError('Booking payment not captured');
      }
      await tx
        .update(bookingPayments)
        .set({
          status: BookingStatus.PAID,
          gatewayPaymentId: result.gatewayPaymentId,
          paidAt: new Date(),
        })
        .where(eq(bookingPayments.id, row.id));
      await this.notifications.create({
        userId,
        type: 'booking_fee_paid',
        title: `Booking advance ₹${(Number(row.amountPaisa) / 100).toFixed(2)} paid`,
        body: 'This amount will be deducted from your final quote.',
        data: { bookingId: row.id, amountPaisa: Number(row.amountPaisa) },
      });
      return {
        bookingId: row.id,
        status: BookingStatus.PAID,
        idempotent: false,
      };
    });
  }

  /**
   * Settle a booking from the checkout result the app just received.
   *
   * The app passes Razorpay's `razorpay_payment_id` + `razorpay_signature`;
   * verifying the HMAC here is enough proof of capture. When those are absent
   * (a retry after the app was killed) the gateway is asked directly. Both
   * paths then use the same idempotent capture as the webhook.
   */
  async confirmRazorpay(
    userId: string,
    bookingId: string,
    input?: { razorpayPaymentId?: string; razorpaySignature?: string },
  ) {
    const row = await this.getForCustomer(userId, bookingId);
    if (row.status === BookingStatus.PAID) {
      return { bookingId: row.id, status: row.status, idempotent: true };
    }
    if (row.status !== BookingStatus.PENDING) {
      throw new ConflictError(`Booking payment is ${row.status}`);
    }
    if (row.gateway !== 'razorpay' || !row.gatewayOrderId) {
      throw new ConflictError('Booking payment was not created with Razorpay');
    }

    const paymentId = input?.razorpayPaymentId;
    if (paymentId && input?.razorpaySignature) {
      if (!this.provider.verifyPaymentSignature) {
        throw new UnprocessableError(
          'Payment signature verification is not configured',
        );
      }
      const valid = this.provider.verifyPaymentSignature({
        gatewayOrderId: row.gatewayOrderId,
        gatewayPaymentId: paymentId,
        signature: input.razorpaySignature,
      });
      if (!valid) {
        throw new UnprocessableError('Invalid Razorpay payment signature');
      }
      return this.captureFromGateway(row.gatewayOrderId, paymentId);
    }

    const captured = await this.fetchCaptured(row);
    if (!captured) {
      throw new ConflictError('Razorpay has not captured this payment yet');
    }
    return this.captureFromGateway(row.gatewayOrderId, captured);
  }

  /** Ask the gateway whether a pending advance was actually paid. */
  private async fetchCaptured(
    row: typeof bookingPayments.$inferSelect,
  ): Promise<string | null> {
    if (row.gateway !== 'razorpay' || !row.gatewayOrderId) return null;
    if (!this.provider.fetchCapturedPayment) return null;
    const captured = await this.provider.fetchCapturedPayment(
      row.gatewayOrderId,
    );
    if (!captured) return null;
    if (captured.amountPaisa !== Number(row.amountPaisa)) {
      throw new UnprocessableError(
        'Captured amount does not match the booking advance',
      );
    }
    return captured.gatewayPaymentId;
  }

  /**
   * Repair a pending advance whose payment succeeded but was never reported
   * to us. Only orders old enough to have been paid are queried, and a
   * gateway error is ignored so resuming a checkout still works.
   */
  private async reconcileIfCaptured(
    row: typeof bookingPayments.$inferSelect,
  ): Promise<typeof bookingPayments.$inferSelect> {
    if (row.status !== BookingStatus.PENDING) return row;
    if (row.gateway !== 'razorpay') return row;
    if (Date.now() - new Date(row.createdAt).getTime() < 30_000) return row;

    let paymentId: string | null = null;
    try {
      paymentId = await this.fetchCaptured(row);
    } catch {
      return row;
    }
    if (!paymentId) return row;

    await this.captureFromGateway(row.gatewayOrderId!, paymentId);
    const updated = await this.db()
      .select()
      .from(bookingPayments)
      .where(eq(bookingPayments.id, row.id))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    return updated ?? row;
  }

  /**
   * Release a pending gateway advance left behind by a dismissed checkout so
   * the customer can pay from wallet.
   *
   * Unlike `reconcileIfCaptured` (used when resuming a checkout, where a
   * gateway hiccup is harmless), a failed gateway lookup propagates here: the
   * wallet must never take over while the gateway state is unknown, or the
   * customer could be charged twice. A captured order is settled and returned
   * `paid`; an uncaptured one is marked `failed` so it no longer blocks the
   * wallet.
   */
  private async settleAbandonedOnlineOrder(
    row: typeof bookingPayments.$inferSelect,
  ): Promise<typeof bookingPayments.$inferSelect> {
    if (row.status !== BookingStatus.PENDING) return row;

    if (row.gateway === 'razorpay' && row.gatewayOrderId) {
      const captured = await this.fetchCaptured(row);
      if (captured) {
        await this.captureFromGateway(row.gatewayOrderId, captured);
        const paid = await this.db()
          .select()
          .from(bookingPayments)
          .where(eq(bookingPayments.id, row.id))
          .limit(1)
          .then((rows) => rows[0] ?? null);
        return paid ?? row;
      }
    }

    // Local/demo orders have no gateway to query, and a Razorpay order the
    // gateway does not report as captured was never paid — safe to abandon.
    const [failed] = await this.db()
      .update(bookingPayments)
      .set({
        status: BookingStatus.FAILED,
        metadata: {
          ...(row.metadata ?? {}),
          abandonedAt: new Date().toISOString(),
          abandonedReason: 'wallet_takeover',
        },
      })
      .where(
        and(
          eq(bookingPayments.id, row.id),
          eq(bookingPayments.status, BookingStatus.PENDING),
        ),
      )
      .returning();
    if (failed) return failed;

    // Another request changed the row between our read and this update.
    const current = await this.db()
      .select()
      .from(bookingPayments)
      .where(eq(bookingPayments.id, row.id))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    if (current?.status === BookingStatus.PAID) return current;
    throw new ConflictError(
      'A booking payment is already pending — finish that checkout or try again shortly',
    );
  }

  /** Razorpay webhook path — signature has already been verified. */
  async captureFromGateway(gatewayOrderId: string, gatewayPaymentId: string) {
    return this.db().transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(bookingPayments)
        .where(eq(bookingPayments.gatewayOrderId, gatewayOrderId))
        .for('update')
        .limit(1);
      if (!row) throw new NotFoundError('Booking payment not found');
      if (row.status === BookingStatus.PAID) {
        return { bookingId: row.id, status: row.status, idempotent: true };
      }
      if (row.status !== BookingStatus.PENDING) {
        throw new ConflictError(`Booking payment is ${row.status}`);
      }
      await tx
        .update(bookingPayments)
        .set({
          status: BookingStatus.PAID,
          gatewayPaymentId,
          paidAt: new Date(),
        })
        .where(eq(bookingPayments.id, row.id));
      await this.notifications.create({
        userId: row.customerId,
        type: 'booking_fee_paid',
        title: `Booking advance ₹${(Number(row.amountPaisa) / 100).toFixed(2)} paid`,
        body: 'This amount will be deducted from your final quote.',
        data: { bookingId: row.id, amountPaisa: Number(row.amountPaisa) },
      });
      return {
        bookingId: row.id,
        status: BookingStatus.PAID,
        idempotent: false,
      };
    });
  }

  /**
   * Attach a paid advance to the request being created. Runs inside the
   * request transaction, so a failed claim rolls the request back.
   */
  async claimForRequestWithinTx(
    tx: Tx,
    userId: string,
    bookingId: string,
    requestId: string,
  ) {
    const [row] = await tx
      .select()
      .from(bookingPayments)
      .where(eq(bookingPayments.id, bookingId))
      .for('update')
      .limit(1);
    if (!row || row.customerId !== userId) {
      throw new NotFoundError('Booking payment not found');
    }
    if (row.status === BookingStatus.APPLIED && row.requestId === requestId) {
      return row;
    }
    if (row.status !== BookingStatus.PAID || row.requestId) {
      throw new ConflictError(
        row.status === BookingStatus.PENDING
          ? 'Booking advance has not been paid yet'
          : `Booking advance is ${row.status} and cannot be used`,
      );
    }
    const [updated] = await tx
      .update(bookingPayments)
      .set({
        status: BookingStatus.APPLIED,
        requestId,
        appliedAt: new Date(),
      })
      .where(eq(bookingPayments.id, row.id))
      .returning();
    return updated ?? row;
  }

  /** The advance attached to a request (used by the quote/payment views). */
  async getForRequest(requestId: string) {
    return this.db()
      .select()
      .from(bookingPayments)
      .where(eq(bookingPayments.requestId, requestId))
      .limit(1)
      .then((rows) => rows[0] ?? null);
  }

  async getForRequestWithinTx(
    tx: Tx,
    requestId: string,
    forUpdate = false,
  ): Promise<typeof bookingPayments.$inferSelect | null> {
    if (forUpdate) {
      return tx
        .select()
        .from(bookingPayments)
        .where(eq(bookingPayments.requestId, requestId))
        .for('update')
        .limit(1)
        .then((rows) => rows[0] ?? null);
    }
    return tx
      .select()
      .from(bookingPayments)
      .where(eq(bookingPayments.requestId, requestId))
      .limit(1)
      .then((rows) => rows[0] ?? null);
  }

  /**
   * Customer cancelled → the advance is forfeited (non-refundable).
   * Idempotent: a booking that is no longer `applied` is left untouched.
   */
  async forfeitForRequestWithinTx(tx: Tx, requestId: string, reason?: string) {
    const [row] = await tx
      .select()
      .from(bookingPayments)
      .where(eq(bookingPayments.requestId, requestId))
      .for('update')
      .limit(1);
    if (!row || row.status !== BookingStatus.APPLIED) return null;
    const [updated] = await tx
      .update(bookingPayments)
      .set({
        status: BookingStatus.FORFEITED,
        forfeitedAt: new Date(),
        metadata: {
          ...(row.metadata ?? {}),
          forfeitReason: reason ?? 'customer_cancelled',
        },
      })
      .where(eq(bookingPayments.id, row.id))
      .returning();
    await this.notifications.create({
      userId: row.customerId,
      type: 'booking_fee_forfeited',
      title: `Booking advance ₹${(Number(row.amountPaisa) / 100).toFixed(2)} not refunded`,
      body: 'The booking was cancelled, so the advance is non-refundable.',
      data: { bookingId: row.id, amountPaisa: Number(row.amountPaisa) },
    });
    return updated ?? row;
  }

  async forfeitForRequest(requestId: string, reason?: string) {
    return this.db().transaction(async (tx) =>
      this.forfeitForRequestWithinTx(tx, requestId, reason),
    );
  }

  /**
   * Move the advance into the customer wallet.
   *
   * Used when no worker was found, and when the customer cancels while
   * matching or before the worker verifies the start OTP. A gateway-funded
   * advance becomes a refundable funding lot tied to the captured payment; a
   * wallet-funded advance reverses its spend and restores the original lots.
   * Only a cancellation after the job started is forfeited (see
   * `forfeitForRequestWithinTx`).
   */
  async creditForRequestWithinTx(
    tx: Tx,
    requestId: string,
    reason: string = 'no_match',
  ): Promise<typeof bookingPayments.$inferSelect | null> {
    const [row] = await tx
      .select()
      .from(bookingPayments)
      .where(eq(bookingPayments.requestId, requestId))
      .for('update')
      .limit(1);
    if (!row || row.status !== BookingStatus.APPLIED) return null;

    let creditedPaisa = 0;
    if (row.gateway === 'wallet') {
      const spend = await this.lots.getSpendForReferenceWithinTx(
        tx,
        'booking',
        row.id,
      );
      if (!spend) {
        throw new ConflictError(
          'The wallet spend for this booking is missing — contact support',
        );
      }
      creditedPaisa = await this.lots.reverseSpendWithinTx(tx, {
        spendId: spend.id,
        amountPaisa: Number(row.amountPaisa),
        reason: `booking_${reason}`,
      });
    } else if (row.gateway !== 'none' && row.gatewayPaymentId) {
      const wallet = await this.ledger.getOrCreateWalletWithinTx(
        tx,
        'customer',
        row.customerId,
      );
      if (!wallet) throw new NotFoundError('Wallet not found');
      creditedPaisa = Number(row.amountPaisa);
      await this.ledger.applyWithinTx(tx, {
        walletId: wallet.id,
        type: LedgerType.BOOKING_CREDIT,
        direction: TxnDirection.CREDIT,
        amountPaisa: creditedPaisa,
        referenceId: row.id,
        metadata: {
          reason,
          gateway: row.gateway,
          gatewayPaymentId: row.gatewayPaymentId,
        },
      });
      await this.lots.createFundingWithinTx(tx, {
        walletId: wallet.id,
        source: 'booking_refund',
        sourceId: row.id,
        gateway: row.gateway ?? 'none',
        gatewayPaymentId: row.gatewayPaymentId,
        gatewayOrderId: row.gatewayOrderId,
        amountPaisa: creditedPaisa,
        metadata: { bookingId: row.id, reason },
      });
    }

    const [updated] = await tx
      .update(bookingPayments)
      .set({
        status: BookingStatus.CREDITED,
        creditedAt: new Date(),
        metadata: {
          ...(row.metadata ?? {}),
          creditReason: reason,
          creditedPaisa,
        },
      })
      .where(eq(bookingPayments.id, row.id))
      .returning();

    if (creditedPaisa > 0) {
      await this.notifications.create({
        userId: row.customerId,
        type: 'booking_fee_credited',
        title: `₹${(creditedPaisa / 100).toFixed(2)} added to your wallet`,
        body: 'Your booking was cancelled before start — reuse it or refund it to your original payment method.',
        data: { bookingId: row.id, amountPaisa: creditedPaisa },
      });
    } else {
      await this.notifications.create({
        userId: row.customerId,
        type: 'booking_fee_released',
        title: 'Your booking advance is released',
        body: 'The request closed without a completed booking.',
        data: { bookingId: row.id, amountPaisa: 0 },
      });
    }

    return updated ?? row;
  }

  async creditForRequest(requestId: string, reason?: string): Promise<boolean> {
    return this.db().transaction(async (tx) => {
      const credited = await this.creditForRequestWithinTx(
        tx,
        requestId,
        reason,
      );
      return Boolean(credited);
    });
  }

  /**
   * Mark the advance as consumed by a settled job. Returns the overpaid
   * remainder (when the quote is below the advance) so the caller can credit
   * it back to the customer's wallet.
   *
   * Idempotent — a second settle returns 0.
   */
  async settleWithinTx(
    tx: Tx,
    input: {
      bookingPaymentId: string | null;
      jobId: string;
      creditPaisa: number;
    },
  ): Promise<number> {
    if (!input.bookingPaymentId) return 0;
    const [row] = await tx
      .select()
      .from(bookingPayments)
      .where(eq(bookingPayments.id, input.bookingPaymentId))
      .for('update')
      .limit(1);
    if (!row) return 0;
    if (row.status === BookingStatus.SETTLED) return 0;
    if (
      row.status !== BookingStatus.APPLIED &&
      row.status !== BookingStatus.PAID
    ) {
      return 0;
    }
    await tx
      .update(bookingPayments)
      .set({
        status: BookingStatus.SETTLED,
        settledAt: new Date(),
        jobId: input.jobId,
      })
      .where(eq(bookingPayments.id, row.id));
    return Math.max(0, Number(row.amountPaisa) - Math.round(input.creditPaisa));
  }

  private async lockById(tx: Tx, bookingId: string) {
    const [row] = await tx
      .select()
      .from(bookingPayments)
      .where(eq(bookingPayments.id, bookingId))
      .for('update')
      .limit(1);
    if (!row) throw new NotFoundError('Booking payment not found');
    return row;
  }

  private paymentResponse(
    row: typeof bookingPayments.$inferSelect,
    razorpayOrderId?: string,
  ) {
    const amountPaisa = Number(row.amountPaisa);
    return {
      bookingId: row.id,
      paymentId: row.id,
      status: row.status,
      gateway: row.gateway,
      gatewayOrderId: row.gatewayOrderId,
      // Reusing a pending Razorpay booking must still hand the checkout the
      // order id; for Razorpay `gatewayOrderId` is the order id.
      razorpayOrderId:
        razorpayOrderId ??
        (row.gateway === 'razorpay'
          ? (row.gatewayOrderId ?? undefined)
          : undefined),
      amountPaisa: row.status === BookingStatus.PENDING ? amountPaisa : 0,
      feePaisa: amountPaisa,
      requestId: row.requestId,
    };
  }
}
