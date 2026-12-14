import 'reflect-metadata';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, getTableColumns, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DrizzleService } from '../db/drizzle.service';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import {
  jobs,
  jobStatusEvents,
  jobEvidence,
  ratings,
  workerFeedback,
  requests,
  requestOffers,
  addresses,
  workers,
  payments,
  services,
  user,
} from '../db/index';
import {
  ConflictError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from '../common/errors';
import { NotificationsService } from '../notifications/notifications.service';
import { CatalogService } from '../catalog/catalog.service';
import { RequestsService } from '../requests/requests.service';
import { BookingsService } from '../bookings/bookings.service';
import { computeBookingDeduction } from '../bookings/booking-math';
import { JobStatus, JobActor, canTransition, isPreStart } from './job-state';
import { OtpService, OTP_MAX_ATTEMPTS, OTP_TTL_MS } from './otp.service';

type Db = NodePgDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export const submitQuoteSchema = z.object({
  amountPaisa: z.number().int().min(1).max(10_000_000_000),
  note: z.string().trim().max(1000).optional().nullable(),
  durationMin: z.number().int().min(5).max(1440).optional().nullable(),
});

export const startOtpVerifySchema = z.object({
  otp: z.string().regex(/^\d{6}$/, 'OTP must be 6 digits'),
});

export const completeOtpVerifySchema = z.object({
  otp: z.string().regex(/^\d{6}$/, 'OTP must be 6 digits'),
  materialsPaisa: z.number().int().min(0).max(10_000_000_000).optional(),
});

export const ratingSchema = z.object({
  stars: z.number().int().min(1).max(5),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  comment: z.string().trim().max(2000).optional().nullable(),
});

export const workerFeedbackSchema = z.object({
  flagType: z.enum(['rude', 'no-show', 'unsafe']),
  note: z.string().trim().max(2000).optional().nullable(),
});

export const evidenceSchema = z.object({
  kind: z.enum(['photo', 'note']),
  objectKey: z.string().trim().min(1).max(500).optional(),
  note: z.string().trim().min(1).max(2000).optional(),
});

/** Quote waiting-window before the sweeper cancels (docs/05 §7: 10m). */
export const QUOTE_WAIT_MS = 10 * 60_000;

/**
 * J01–J09 — the job lifecycle and OTP trust system.
 *
 * Every mutation:
 *  1. loads the job inside a transaction and locks the row (FOR UPDATE)
 *  2. checks the actor owns the job
 *  3. validates the transition against the state machine (job-state.ts)
 *  4. writes the mutation + an immutable `job_status_events` row
 *
 * OTPs (J04/J05): 6 digits, 5-min TTL, max 3 attempts; stored as
 * `salt:sha256` + AES-GCM so the customer reveal endpoint can show the code.
 */
@Injectable()
export class JobsService {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly otp: OtpService,
    private readonly notifications: NotificationsService,
    private readonly catalog: CatalogService,
    private readonly requests: RequestsService,
    private readonly bookings: BookingsService,
  ) {}

  private db(): Db {
    return this.drizzle.get();
  }

  // ------------------------------------------------------------------
  // J02 — worker submits a quote
  // ------------------------------------------------------------------
  async submitQuote(jobId: string, workerUserId: string, input: unknown) {
    const dto = parseOrThrow(submitQuoteSchema, input);
    return this.db().transaction(async (tx) => {
      const job = await this.lockJob(tx, jobId);
      await this.assertWorker(tx, job, workerUserId);
      this.assertTransition(
        tx,
        job,
        JobStatus.QUOTE_SUBMITTED,
        JobActor.WORKER,
      );

      // The pro's quote is the price: there is no catalog band to cap it.
      await tx
        .update(jobs)
        .set({
          status: JobStatus.QUOTE_SUBMITTED,
          quotePaisa: dto.amountPaisa,
          quoteNote: dto.note ?? null,
          quoteDurationMin: dto.durationMin ?? null,
        })
        .where(eq(jobs.id, job.id));
      await this.recordEvent(tx, {
        jobId: job.id,
        fromStatus: job.status,
        toStatus: JobStatus.QUOTE_SUBMITTED,
        actorType: JobActor.WORKER,
        actorId: workerUserId,
        metadata: { amountPaisa: dto.amountPaisa },
      });
      await this.notifications.create({
        userId: job.customerId,
        type: 'quote_submitted',
        title: 'Worker sent a quote',
        body: `Quote: ₹${(dto.amountPaisa / 100).toFixed(2)} — review and approve.`,
        data: { jobId: job.id, amountPaisa: dto.amountPaisa },
      });
      return this.loadJob(tx, job.id);
    });
  }

  // ------------------------------------------------------------------
  // J03 — customer approves / rejects the quote
  // ------------------------------------------------------------------
  async decideQuote(
    jobId: string,
    customerUserId: string,
    action: 'approve' | 'reject',
    rejectReason?: string,
  ) {
    return this.db().transaction(async (tx) => {
      const job = await this.lockJob(tx, jobId);
      this.assertCustomer(tx, job, customerUserId);

      if (action === 'approve') {
        this.assertTransition(
          tx,
          job,
          JobStatus.QUOTE_APPROVED,
          JobActor.CUSTOMER,
        );
        await tx
          .update(jobs)
          .set({ status: JobStatus.QUOTE_APPROVED })
          .where(eq(jobs.id, job.id));
        await this.recordEvent(tx, {
          jobId: job.id,
          fromStatus: job.status,
          toStatus: JobStatus.QUOTE_APPROVED,
          actorType: JobActor.CUSTOMER,
          actorId: customerUserId,
        });
        await this.notifications.create({
          userId: job.customerId,
          type: 'quote_approved',
          title: 'Quote approved',
          body: 'The worker has been notified — the job can start.',
          data: { jobId: job.id },
        });
        const worker = await tx
          .select({ userId: workers.userId })
          .from(workers)
          .where(eq(workers.id, job.workerId))
          .limit(1)
          .then((rows) => rows[0]);
        if (worker) {
          await this.notifications.create({
            userId: worker.userId,
            type: 'quote_approved',
            title: 'Customer approved your quote',
            body: `Job ${job.id.slice(0, 8)} — get ready to start.`,
            data: { jobId: job.id },
          });
        }
        return this.loadJob(tx, job.id);
      }

      // reject → job cancelled; request returns to searching + re-broadcast
      this.assertTransition(tx, job, JobStatus.CANCELLED, JobActor.CUSTOMER);
      await tx
        .update(jobs)
        .set({
          status: JobStatus.CANCELLED,
          cancelledReason: rejectReason ?? 'quote_rejected',
        })
        .where(eq(jobs.id, job.id));
      await this.recordEvent(tx, {
        jobId: job.id,
        fromStatus: job.status,
        toStatus: JobStatus.CANCELLED,
        actorType: JobActor.CUSTOMER,
        actorId: customerUserId,
        metadata: { reason: rejectReason ?? 'quote_rejected' },
      });

      const rejectedWorker = await tx
        .select({ userId: workers.userId })
        .from(workers)
        .where(eq(workers.id, job.workerId))
        .limit(1)
        .then((rows) => rows[0]);
      if (rejectedWorker) {
        await this.notifications.create({
          userId: rejectedWorker.userId,
          type: 'quote_rejected',
          title: 'Quote declined',
          body: 'The customer declined your quote — this job is closed.',
          data: { jobId: job.id },
        });
      }

      const request = await tx
        .select()
        .from(requests)
        .where(eq(requests.id, job.requestId))
        .limit(1)
        .then((rows) => rows[0]);
      if (request && request.status === 'accepted') {
        await tx
          .update(requests)
          .set({ status: 'searching' })
          .where(eq(requests.id, request.id));
        // Free the worker's offer so they are not re-offered this request.
        await tx
          .update(requestOffers)
          .set({ status: 'declined' })
          .where(
            and(
              eq(requestOffers.requestId, request.id),
              eq(requestOffers.workerId, job.workerId),
            ),
          );
        // Re-broadcast to other candidates (background).
        void this.requests.broadcastToCandidates(
          request.id,
          request.serviceId,
          Number(request.lat),
          Number(request.lng),
          Number(request.radiusKm),
        );
      }
      return { id: job.id, status: JobStatus.CANCELLED };
    });
  }

  // ------------------------------------------------------------------
  // J04 — start OTP: customer reveals (generates), worker verifies
  // ------------------------------------------------------------------
  async revealStartOtp(jobId: string, customerUserId: string) {
    const result = await this.db().transaction(async (tx) => {
      const job = await this.lockJob(tx, jobId);
      this.assertCustomer(tx, job, customerUserId);

      if (job.status === JobStatus.QUOTE_APPROVED) {
        this.assertTransition(
          tx,
          job,
          JobStatus.START_PENDING,
          JobActor.CUSTOMER,
        );
        const bundle = this.otp.generate();
        await tx
          .update(jobs)
          .set({
            status: JobStatus.START_PENDING,
            startOtpHash: bundle.hash,
            startOtpEnc: bundle.enc,
            startOtpExpiresAt: bundle.expiresAt,
            startOtpAttempts: 0,
          })
          .where(eq(jobs.id, job.id));
        await this.recordEvent(tx, {
          jobId: job.id,
          fromStatus: job.status,
          toStatus: JobStatus.START_PENDING,
          actorType: JobActor.CUSTOMER,
          actorId: customerUserId,
        });
        await this.notifications.create({
          userId: job.customerId,
          type: 'job_otp_ready',
          title: 'Start OTP ready',
          body: 'Share the code with the worker to begin.',
          data: { jobId: job.id, kind: 'start' },
        });
        // The worker's Jobs card moves to "start code needed" the same moment;
        // without this the list would still read "quote approved" until focus.
        const worker = await tx
          .select({ userId: workers.userId })
          .from(workers)
          .where(eq(workers.id, job.workerId))
          .limit(1)
          .then((rows) => rows[0]);
        if (worker) {
          await this.notifications.create({
            userId: worker.userId,
            type: 'job_otp_ready',
            title: 'Start code ready',
            body: 'The customer shared the 6-digit code — enter it to begin.',
            data: { jobId: job.id, kind: 'start' },
          });
        }
        return { otp: bundle.plain, expiresInSeconds: OTP_TTL_MS / 1000 };
      }

      // Already generated → reveal the stored code (until expiry).
      if (job.status === JobStatus.START_PENDING && job.startOtpEnc) {
        if (
          job.startOtpExpiresAt &&
          job.startOtpExpiresAt.getTime() < Date.now()
        ) {
          // Expired → regenerate so the flow never dead-ends (docs: 5-min TTL).
          const bundle = this.otp.generate();
          await tx
            .update(jobs)
            .set({
              startOtpHash: bundle.hash,
              startOtpEnc: bundle.enc,
              startOtpExpiresAt: bundle.expiresAt,
              startOtpAttempts: 0,
            })
            .where(eq(jobs.id, job.id));
          return { otp: bundle.plain, expiresInSeconds: OTP_TTL_MS / 1000 };
        }
        return {
          otp: this.otp.decrypt(job.startOtpEnc),
          expiresInSeconds: this.remainingSeconds(job.startOtpExpiresAt),
        };
      }
      throw new ConflictError(
        `Cannot reveal a start OTP in status "${job.status}"`,
      );
    });
    // Optional SMS layer (best-effort, after commit): customer also gets the
    // code by text. Failures are swallowed — the in-app OTP above is primary.
    void this.notifications
      .sendJobOtpSms(customerUserId, jobId, result.otp)
      .catch(() => undefined);
    return result;
  }

  /** J05 — customer reveals the completion OTP (generated by markDone). */
  async revealCompleteOtp(jobId: string, customerUserId: string) {
    const result = await this.db().transaction(async (tx) => {
      const job = await this.lockJob(tx, jobId);
      this.assertCustomer(tx, job, customerUserId);
      if (job.status !== JobStatus.COMPLETION_PENDING || !job.completeOtpEnc) {
        throw new ConflictError(
          `Cannot reveal a completion OTP in status "${job.status}"`,
        );
      }
      if (
        job.completeOtpExpiresAt &&
        job.completeOtpExpiresAt.getTime() < Date.now()
      ) {
        throw new ConflictError(
          'Completion OTP has expired — ask the worker to mark done again',
        );
      }
      return {
        otp: this.otp.decrypt(job.completeOtpEnc),
        expiresInSeconds: this.remainingSeconds(job.completeOtpExpiresAt),
      };
    });
    // Optional SMS re-send (best-effort, after commit) — same code as in-app.
    void this.notifications
      .sendJobOtpSms(customerUserId, jobId, result.otp)
      .catch(() => undefined);
    return result;
  }

  async verifyStartOtp(jobId: string, workerUserId: string, input: unknown) {
    const dto = parseOrThrow(startOtpVerifySchema, input);
    await this.verifyOtpWithPersistedAttempts(
      jobId,
      workerUserId,
      dto.otp,
      'start',
      'startOtp',
    );
    // Success: locked transition + startedAt now that the OTP is verified.
    return this.db().transaction(async (tx) => {
      const job = await this.lockJob(tx, jobId);
      await this.assertWorker(tx, job, workerUserId);
      if (job.status !== JobStatus.START_PENDING) {
        throw new ConflictError(
          `Cannot verify a start OTP in status "${job.status}"`,
        );
      }
      await this.transitionVerifiedOtp(
        tx,
        job,
        JobStatus.IN_PROGRESS,
        'startOtp',
        workerUserId,
      );
      await tx
        .update(jobs)
        .set({ startedAt: new Date() })
        .where(eq(jobs.id, job.id));
      await this.notifications.create({
        userId: job.customerId,
        type: 'job_started',
        title: 'Job started',
        body: 'The worker is on site.',
        data: { jobId: job.id },
      });
      return this.loadJob(tx, job.id);
    });
  }

  // ------------------------------------------------------------------
  // J05 — complete OTP: worker marks done, then verifies the completion code
  // ------------------------------------------------------------------
  async markDone(jobId: string, workerUserId: string) {
    const result = await this.db().transaction(async (tx) => {
      const job = await this.lockJob(tx, jobId);
      await this.assertWorker(tx, job, workerUserId);

      // The completion code can expire (or run out of attempts) while the job
      // waits on the customer. Regenerating it is the documented recovery
      // ("ask the worker to mark done again"), so keep the job in
      // completion_pending and only replace the code.
      if (job.status === JobStatus.COMPLETION_PENDING) {
        const bundle = this.otp.generate();
        await tx
          .update(jobs)
          .set({
            completeOtpHash: bundle.hash,
            completeOtpEnc: bundle.enc,
            completeOtpExpiresAt: bundle.expiresAt,
            completeOtpAttempts: 0,
          })
          .where(eq(jobs.id, job.id));
        await this.notifications.create({
          userId: job.customerId,
          type: 'job_completion_otp',
          title: 'New completion code',
          body: 'The previous code expired — share the new one with the worker.',
          data: { jobId: job.id },
        });
        return {
          status: JobStatus.COMPLETION_PENDING,
          otp: bundle.plain,
          customerId: job.customerId,
        };
      }

      this.assertTransition(
        tx,
        job,
        JobStatus.COMPLETION_PENDING,
        JobActor.WORKER,
      );
      const bundle = this.otp.generate();
      await tx
        .update(jobs)
        .set({
          status: JobStatus.COMPLETION_PENDING,
          completeOtpHash: bundle.hash,
          completeOtpEnc: bundle.enc,
          completeOtpExpiresAt: bundle.expiresAt,
          completeOtpAttempts: 0,
        })
        .where(eq(jobs.id, job.id));
      await this.recordEvent(tx, {
        jobId: job.id,
        fromStatus: job.status,
        toStatus: JobStatus.COMPLETION_PENDING,
        actorType: JobActor.WORKER,
        actorId: workerUserId,
      });
      await this.notifications.create({
        userId: job.customerId,
        type: 'job_completion_otp',
        title: 'Job done — complete OTP',
        body: 'Share the completion code with the worker to close the job.',
        data: { jobId: job.id },
      });
      return {
        status: JobStatus.COMPLETION_PENDING,
        otp: bundle.plain,
        customerId: job.customerId,
      };
    });
    // Optional SMS layer (best-effort, after commit): customer gets the
    // completion code by text proactively. Contract unchanged ({ status }).
    void this.notifications
      .sendJobOtpSms(result.customerId, jobId, result.otp)
      .catch(() => undefined);
    return { status: result.status };
  }

  async verifyCompleteOtp(jobId: string, workerUserId: string, input: unknown) {
    const dto = parseOrThrow(completeOtpVerifySchema, input);
    await this.verifyOtpWithPersistedAttempts(
      jobId,
      workerUserId,
      dto.otp,
      'complete',
      'completeOtp',
    );
    return this.db().transaction(async (tx) => {
      const job = await this.lockJob(tx, jobId);
      await this.assertWorker(tx, job, workerUserId);
      if (job.status !== JobStatus.COMPLETION_PENDING) {
        throw new ConflictError(
          `Cannot verify a completion OTP in status "${job.status}"`,
        );
      }
      await this.transitionVerifiedOtp(
        tx,
        job,
        JobStatus.COMPLETED,
        'completeOtp',
        workerUserId,
      );
      await tx
        .update(jobs)
        .set({
          completedAt: new Date(),
          labourPaisa: job.quotePaisa ?? null,
          materialsPaisa: dto.materialsPaisa ?? null,
          paymentMethod: null,
        })
        .where(eq(jobs.id, job.id));
      await tx
        .update(workers)
        .set({ jobsCompleted: sql`${workers.jobsCompleted} + 1` })
        .where(eq(workers.id, job.workerId));
      await this.notifications.create({
        userId: job.customerId,
        type: 'job_completed',
        title: 'Job completed',
        body: 'Rate the worker to close the loop.',
        data: { jobId: job.id },
      });
      return this.loadJob(tx, job.id);
    });
  }

  // ------------------------------------------------------------------
  // J07 — cancellations (customer pre-start; admin after start)
  // ------------------------------------------------------------------
  async cancelByCustomer(
    jobId: string,
    customerUserId: string,
    reason?: string,
  ) {
    return this.db().transaction(async (tx) => {
      const job = await this.lockJob(tx, jobId);
      this.assertCustomer(tx, job, customerUserId);
      if (!isPreStart(job.status as JobStatus)) {
        throw new ConflictError(
          `Cannot cancel after start in status "${job.status}" — contact support`,
        );
      }
      this.assertTransition(tx, job, JobStatus.CANCELLED, JobActor.CUSTOMER);
      await tx
        .update(jobs)
        .set({ status: JobStatus.CANCELLED, cancelledReason: reason ?? null })
        .where(eq(jobs.id, job.id));
      await this.recordEvent(tx, {
        jobId: job.id,
        fromStatus: job.status,
        toStatus: JobStatus.CANCELLED,
        actorType: JobActor.CUSTOMER,
        actorId: customerUserId,
        metadata: { reason: reason ?? null },
      });
      // Pre-start cancellation is refundable: the worker has not verified the
      // start OTP, so the ₹149 advance is moved into the customer wallet.
      // Once the job is `in_progress` the customer can no longer cancel here;
      // an admin after-start cancellation still forfeits it (see adminAction).
      const booking = await this.bookings.creditForRequestWithinTx(
        tx,
        job.requestId,
        'customer_cancelled',
      );
      const cancelledWorker = await tx
        .select({ userId: workers.userId })
        .from(workers)
        .where(eq(workers.id, job.workerId))
        .limit(1)
        .then((rows) => rows[0]);
      if (cancelledWorker) {
        await this.notifications.create({
          userId: cancelledWorker.userId,
          type: 'job_cancelled',
          title: 'Job cancelled',
          body: 'The customer cancelled this job before it started.',
          data: { jobId: job.id },
        });
      }
      return {
        id: job.id,
        status: JobStatus.CANCELLED,
        bookingForfeited: false,
        bookingReleased: false,
        bookingCredited: Boolean(booking),
        bookingCreditedPaisa: booking ? Number(booking.amountPaisa) : 0,
        bookingFeePaisa: booking ? Number(booking.amountPaisa) : 0,
      };
    });
  }

  /** Admin ops — cancel after start (contested) or dispute; refund hook Phase 5. */
  async adminAction(
    jobId: string,
    adminUserId: string,
    action: 'cancel_after_start' | 'dispute',
    note?: string,
  ) {
    return this.db().transaction(async (tx) => {
      const job = await this.lockJob(tx, jobId);
      const target =
        action === 'cancel_after_start'
          ? JobStatus.CANCELLED_AFTER_START
          : JobStatus.DISPUTED;
      this.assertTransition(tx, job, target, JobActor.ADMIN);
      await tx
        .update(jobs)
        .set({ status: target, cancelledReason: note ?? null })
        .where(eq(jobs.id, job.id));
      await this.recordEvent(tx, {
        jobId: job.id,
        fromStatus: job.status,
        toStatus: target,
        actorType: JobActor.ADMIN,
        actorId: adminUserId,
        metadata: { note: note ?? null },
      });
      // A started job that ops cancels is terminal for the advance too;
      // disputes stay open until support resolves them.
      if (action === 'cancel_after_start') {
        await this.bookings.forfeitForRequestWithinTx(
          tx,
          job.requestId,
          note ?? 'admin_cancelled_after_start',
        );
      }
      // Ops actions move the job to a terminal state the worker is watching;
      // push it so the Jobs tab reflects the decision without a refocus.
      const affectedWorker = await tx
        .select({ userId: workers.userId })
        .from(workers)
        .where(eq(workers.id, job.workerId))
        .limit(1)
        .then((rows) => rows[0]);
      if (affectedWorker) {
        await this.notifications.create({
          userId: affectedWorker.userId,
          type: action === 'dispute' ? 'job_disputed' : 'job_cancelled',
          title: action === 'dispute' ? 'Job under review' : 'Job cancelled',
          body:
            action === 'dispute'
              ? 'A dispute was raised — SERVIO support is reviewing this job.'
              : 'SERVIO support cancelled this job after it started.',
          data: { jobId: job.id },
        });
      }
      return { id: job.id, status: target };
    });
  }

  // ------------------------------------------------------------------
  // J06 — job view + timeline for both parties
  // ------------------------------------------------------------------
  async listForCustomer(customerUserId: string, status?: string) {
    const conds = [eq(jobs.customerId, customerUserId)];
    if (status) conds.push(eq(jobs.status, status));
    return this.db()
      .select()
      .from(jobs)
      .where(and(...conds))
      .orderBy(desc(jobs.createdAt))
      .limit(100);
  }

  async listForWorker(workerUserId: string, status?: string) {
    const worker = await this.db()
      .select({ id: workers.id })
      .from(workers)
      .where(eq(workers.userId, workerUserId))
      .limit(1)
      .then((rows) => rows[0]);
    if (!worker) return [];
    const conds = [eq(jobs.workerId, worker.id)];
    if (status) conds.push(eq(jobs.status, status));
    const rows = await this.db()
      .select({
        ...getTableColumns(jobs),
        requestTitle: requests.title,
        serviceName: services.name,
        serviceSlug: services.slug,
        customerName: user.name,
        customerImage: user.image,
        addressCity: addresses.city,
        addressLabel: addresses.label,
        addressLine1: addresses.line1,
        requestLat: requests.lat,
        requestLng: requests.lng,
      })
      .from(jobs)
      .innerJoin(requests, eq(jobs.requestId, requests.id))
      .innerJoin(services, eq(jobs.serviceId, services.id))
      .leftJoin(user, eq(jobs.customerId, user.id))
      .leftJoin(addresses, eq(requests.addressId, addresses.id))
      .where(and(...conds))
      .orderBy(desc(jobs.createdAt))
      .limit(100);

    if (rows.length === 0) return [];

    // The worker's list card shows the money and rating state for each job. A
    // single batched read per relation keeps this at three queries total
    // instead of one detail fetch per row (and matches `get`'s field names).
    const jobIds = rows.map((row) => row.id);
    const [paymentRows, ratingRows] = await Promise.all([
      this.db()
        .select({
          jobId: payments.jobId,
          amountPaisa: payments.amountPaisa,
          bookingCreditPaisa: payments.bookingCreditPaisa,
          amountDuePaisa: payments.amountDuePaisa,
          commissionPct: payments.commissionPct,
          commissionPaisa: payments.commissionPaisa,
          method: payments.method,
          status: payments.status,
          paidAt: payments.paidAt,
        })
        .from(payments)
        .where(inArray(payments.jobId, jobIds)),
      this.db()
        .select({ jobId: ratings.jobId, stars: ratings.stars })
        .from(ratings)
        .where(inArray(ratings.jobId, jobIds)),
    ]);

    const paymentByJob = new Map(paymentRows.map((row) => [row.jobId, row]));
    const ratingByJob = new Map(ratingRows.map((row) => [row.jobId, row]));

    return rows.map((row) => ({
      ...row,
      payment: paymentByJob.get(row.id) ?? null,
      rating: ratingByJob.get(row.id) ?? null,
      // The sweeper cancels quotes 10 minutes after the job was created.
      quoteExpiresAt: new Date(row.createdAt.getTime() + QUOTE_WAIT_MS),
    }));
  }

  /** Admin — list jobs with optional status filter. */
  async adminList(status?: string) {
    const conds = [];
    if (status) conds.push(eq(jobs.status, status));
    return this.db()
      .select()
      .from(jobs)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(jobs.createdAt))
      .limit(200);
  }

  /** Admin — deep view: job + timeline + evidence + rating (docs/05 §5). */
  async adminDetail(jobId: string) {
    const job = await this.db()
      .select()
      .from(jobs)
      .where(eq(jobs.id, jobId))
      .limit(1)
      .then((rows) => rows[0]);
    if (!job) throw new NotFoundError('Job not found');
    const [timeline, evidence, rating, feedback] = await Promise.all([
      this.db()
        .select()
        .from(jobStatusEvents)
        .where(eq(jobStatusEvents.jobId, job.id))
        .orderBy(asc(jobStatusEvents.createdAt)),
      this.db()
        .select()
        .from(jobEvidence)
        .where(eq(jobEvidence.jobId, job.id))
        .orderBy(asc(jobEvidence.createdAt)),
      this.db()
        .select()
        .from(ratings)
        .where(eq(ratings.jobId, job.id))
        .limit(1)
        .then((rows) => rows[0] ?? null),
      this.db()
        .select()
        .from(workerFeedback)
        .where(eq(workerFeedback.jobId, job.id))
        .orderBy(asc(workerFeedback.createdAt)),
    ]);
    return { ...job, timeline, evidence, rating, feedback };
  }

  /** J06 — job view + timeline for both parties. */
  async get(jobId: string, userId: string) {
    const job = await this.db()
      .select()
      .from(jobs)
      .where(eq(jobs.id, jobId))
      .limit(1)
      .then((rows) => rows[0]);
    if (!job) throw new NotFoundError('Job not found');
    if (job.customerId !== userId) {
      const worker = await this.db()
        .select({ id: workers.id })
        .from(workers)
        .where(and(eq(workers.userId, userId), eq(workers.id, job.workerId)))
        .limit(1)
        .then((rows) => rows[0]);
      if (!worker) throw new NotFoundError('Job not found');
    }
    const timeline = await this.db()
      .select()
      .from(jobStatusEvents)
      .where(eq(jobStatusEvents.jobId, job.id))
      .orderBy(asc(jobStatusEvents.createdAt));
    const evidence = await this.db()
      .select()
      .from(jobEvidence)
      .where(eq(jobEvidence.jobId, job.id))
      .orderBy(asc(jobEvidence.createdAt));
    const rating = await this.db()
      .select()
      .from(ratings)
      .where(eq(ratings.jobId, job.id))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    // customer app needs the worker card (name, rating, jobs done, KYC badge)
    const worker = await this.db()
      .select({
        id: workers.id,
        userId: workers.userId,
        fullName: workers.fullName,
        city: workers.city,
        kycStatus: workers.kycStatus,
        ratingAvg: workers.ratingAvg,
        ratingCount: workers.ratingCount,
        jobsCompleted: workers.jobsCompleted,
      })
      .from(workers)
      .where(eq(workers.id, job.workerId))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    const payment = await this.db()
      .select()
      .from(payments)
      .where(eq(payments.jobId, job.id))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    // The advance is deducted from the quote, so the app can render
    // "₹800 quote − ₹149 advance = ₹651 to pay" without recomputing it.
    // Both parties see the job, so expose only the amounts/status — never the
    // customer's gateway ids or idempotency key.
    const bookingRow = await this.bookings.getForRequest(job.requestId);
    const booking = bookingRow
      ? {
          id: bookingRow.id,
          status: bookingRow.status,
          amountPaisa: Number(bookingRow.amountPaisa),
          appliedAt: bookingRow.appliedAt,
          settledAt: bookingRow.settledAt,
          forfeitedAt: bookingRow.forfeitedAt,
          creditedAt: bookingRow.creditedAt,
        }
      : null;
    const bookingApplied =
      booking && (booking.status === 'applied' || booking.status === 'settled')
        ? booking.amountPaisa
        : 0;
    const payable = job.quotePaisa
      ? computeBookingDeduction(Number(job.quotePaisa), bookingApplied)
      : null;
    // Both parties need the request context; the worker especially needs the
    // job-site coordinates/address to navigate to the customer.
    const request = await this.db()
      .select({
        id: requests.id,
        title: requests.title,
        description: requests.description,
        photos: requests.photos,
        answers: requests.answers,
        lat: requests.lat,
        lng: requests.lng,
        addressId: requests.addressId,
      })
      .from(requests)
      .where(eq(requests.id, job.requestId))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    const address = request?.addressId
      ? await this.db()
          .select({
            id: addresses.id,
            label: addresses.label,
            line1: addresses.line1,
            line2: addresses.line2,
            landmark: addresses.landmark,
            city: addresses.city,
            pincode: addresses.pincode,
            lat: addresses.lat,
            lng: addresses.lng,
          })
          .from(addresses)
          .where(eq(addresses.id, request.addressId))
          .limit(1)
          .then((rows) => rows[0] ?? null)
      : null;
    // The worker needs to know who they are dealing with and what service the
    // job is for; the raw job row only carries ids.
    const customer = await this.db()
      .select({ id: user.id, name: user.name, image: user.image })
      .from(user)
      .where(eq(user.id, job.customerId))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    const service = await this.db()
      .select({
        id: services.id,
        name: services.name,
        slug: services.slug,
        commissionPct: services.commissionPct,
      })
      .from(services)
      .where(eq(services.id, job.serviceId))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    return {
      ...job,
      request,
      address,
      timeline,
      evidence,
      rating,
      worker,
      payment,
      booking,
      payable,
      customer,
      service,
      // The sweeper cancels quotes 10 minutes after the job was created.
      quoteExpiresAt: new Date(job.createdAt.getTime() + QUOTE_WAIT_MS),
    };
  }

  // ------------------------------------------------------------------
  // J08 — rating + worker feedback
  // ------------------------------------------------------------------
  async rate(jobId: string, customerUserId: string, input: unknown) {
    const dto = parseOrThrow(ratingSchema, input);
    return this.db().transaction(async (tx) => {
      const job = await this.lockJob(tx, jobId);
      this.assertCustomer(tx, job, customerUserId);
      if (job.status !== JobStatus.COMPLETED) {
        throw new ConflictError('Only completed jobs can be rated');
      }
      const existing = await tx
        .select({ id: ratings.id })
        .from(ratings)
        .where(eq(ratings.jobId, job.id))
        .limit(1)
        .then((rows) => rows[0]);
      if (existing) throw new ConflictError('Job already rated');

      await tx.insert(ratings).values({
        jobId: job.id,
        customerId: customerUserId,
        workerId: job.workerId,
        stars: dto.stars,
        tags: dto.tags ?? [],
        comment: dto.comment ?? null,
      });
      await this.recalcRating(tx, job.workerId);
      return { id: job.id, rated: true, stars: dto.stars };
    });
  }

  /** Worker flags customer behaviour — private, admin-visible only. */
  async flagWorkerFeedback(
    jobId: string,
    workerUserId: string,
    input: unknown,
  ) {
    const dto = parseOrThrow(workerFeedbackSchema, input);
    return this.db().transaction(async (tx) => {
      const job = await this.lockJob(tx, jobId);
      await this.assertWorker(tx, job, workerUserId);
      if (job.status !== JobStatus.COMPLETED) {
        throw new ConflictError('Only completed jobs can be flagged');
      }
      const rows = await tx
        .insert(workerFeedback)
        .values({
          jobId: job.id,
          workerId: job.workerId,
          flagType: dto.flagType,
          note: dto.note ?? null,
        })
        .returning();
      return rows[0]!;
    });
  }

  // ------------------------------------------------------------------
  // J09 — evidence hub
  // ------------------------------------------------------------------
  async addEvidence(jobId: string, userId: string, input: unknown) {
    const dto = parseOrThrow(evidenceSchema, input);
    if (dto.kind === 'photo' && !dto.objectKey) {
      throw new ValidationError('photo evidence requires objectKey');
    }
    if (dto.kind === 'note' && !dto.note) {
      throw new ValidationError('note evidence requires text');
    }
    return this.db().transaction(async (tx) => {
      const job = await this.lockJob(tx, jobId);
      if (job.customerId !== userId) {
        await this.assertWorker(tx, job, userId);
      }
      if (
        job.status !== JobStatus.IN_PROGRESS &&
        job.status !== JobStatus.COMPLETED
      ) {
        throw new ConflictError(
          'Evidence can be added while in progress or after completion',
        );
      }
      const rows = await tx
        .insert(jobEvidence)
        .values({
          jobId: job.id,
          uploaderId: userId,
          kind: dto.kind,
          objectKey: dto.objectKey ?? null,
          note: dto.note ?? null,
        })
        .returning();
      return rows[0]!;
    });
  }

  // ------------------------------------------------------------------
  // helpers
  // ------------------------------------------------------------------
  private async lockJob(tx: Tx, jobId: string) {
    const [job] = await tx
      .select()
      .from(jobs)
      .where(eq(jobs.id, jobId))
      .for('update')
      .limit(1);
    if (!job) throw new NotFoundError('Job not found');
    return job;
  }

  private async loadJob(tx: Tx, jobId: string) {
    const [job] = await tx
      .select()
      .from(jobs)
      .where(eq(jobs.id, jobId))
      .limit(1);
    return job;
  }

  private async assertWorker(
    tx: Tx,
    job: { workerId: string },
    workerUserId: string,
  ) {
    const worker = await tx
      .select({ id: workers.id })
      .from(workers)
      .where(eq(workers.userId, workerUserId))
      .limit(1)
      .then((rows) => rows[0]);
    if (!worker || worker.id !== job.workerId) {
      throw new NotFoundError('Job not found');
    }
  }

  private assertCustomer(
    _tx: Tx,
    job: { customerId: string },
    customerUserId: string,
  ) {
    if (job.customerId !== customerUserId) {
      throw new NotFoundError('Job not found');
    }
  }

  private assertTransition(
    _tx: Tx,
    job: { id: string; status: string },
    to: JobStatus,
    actor: JobActor,
  ) {
    if (!canTransition(job.status as JobStatus, to)) {
      throw new ConflictError(
        `Cannot move job ${job.id.slice(0, 8)} from "${job.status}" to "${to}" (actor: ${actor})`,
      );
    }
  }

  private async recordEvent(
    tx: Tx,
    input: {
      jobId: string;
      fromStatus?: string | null;
      toStatus: string;
      actorType: string;
      actorId?: string;
      metadata?: Record<string, unknown>;
    },
  ) {
    await tx.insert(jobStatusEvents).values({
      jobId: input.jobId,
      fromStatus: input.fromStatus ?? null,
      toStatus: input.toStatus,
      actorType: input.actorType,
      actorId: input.actorId ?? null,
      metadata: input.metadata ?? {},
    });
  }

  /**
   * Pre-flight OTP check + persisted attempt counter (docs/05: 3 attempts).
   *
   * Runs WITHOUT a wrapping transaction so the attempt increment on a wrong
   * code survives (a thrown error inside a transaction would roll it back).
   * Only the success path then transitions inside a lock.
   */
  private async verifyOtpWithPersistedAttempts(
    jobId: string,
    workerUserId: string,
    candidate: string,
    kind: 'start' | 'complete',
    field: 'startOtp' | 'completeOtp',
  ): Promise<void> {
    const job = await this.db()
      .select()
      .from(jobs)
      .where(eq(jobs.id, jobId))
      .limit(1)
      .then((rows) => rows[0]);
    if (!job) throw new NotFoundError('Job not found');
    await this.assertWorkerDb(job, workerUserId);
    if (kind === 'start' && job.status !== JobStatus.START_PENDING) {
      throw new ConflictError(
        `Cannot verify a start OTP in status "${job.status}"`,
      );
    }
    if (kind === 'complete' && job.status !== JobStatus.COMPLETION_PENDING) {
      throw new ConflictError(
        `Cannot verify a completion OTP in status "${job.status}"`,
      );
    }
    const hash = field === 'startOtp' ? job.startOtpHash : job.completeOtpHash;
    const attempts =
      (field === 'startOtp' ? job.startOtpAttempts : job.completeOtpAttempts) ??
      0;
    const expiresAt =
      field === 'startOtp' ? job.startOtpExpiresAt : job.completeOtpExpiresAt;
    const verifiedAt =
      field === 'startOtp' ? job.startOtpVerifiedAt : job.completeOtpVerifiedAt;
    if (verifiedAt) throw new ConflictError(`${kind} OTP already verified`);
    if (!hash) throw new ConflictError(`No ${kind} OTP has been generated`);
    if (attempts >= OTP_MAX_ATTEMPTS) {
      throw new ConflictError(
        `Too many ${kind} OTP attempts — ask the customer to regenerate`,
      );
    }
    if (expiresAt && expiresAt.getTime() < Date.now()) {
      throw new ConflictError(
        `${kind} OTP expired — ask the customer to regenerate`,
      );
    }
    if (!this.otp.verify(candidate, hash)) {
      const next = attempts + 1;
      await this.db()
        .update(jobs)
        .set(
          field === 'startOtp'
            ? { startOtpAttempts: next }
            : { completeOtpAttempts: next },
        )
        .where(eq(jobs.id, jobId));
      throw new UnauthorizedError(
        next >= OTP_MAX_ATTEMPTS
          ? 'Wrong OTP — attempts exhausted, regenerate'
          : `Wrong OTP — ${OTP_MAX_ATTEMPTS - next} attempt(s) left`,
      );
    }
  }

  /** Success path: mark verified + record the transition (inside the lock). */
  private async transitionVerifiedOtp(
    tx: Tx,
    job: { id: string; status: string },
    toStatus: JobStatus,
    field: 'startOtp' | 'completeOtp',
    actorId: string,
  ) {
    await tx
      .update(jobs)
      .set({
        ...(field === 'startOtp'
          ? { startOtpVerifiedAt: new Date(), status: toStatus }
          : { completeOtpVerifiedAt: new Date(), status: toStatus }),
      })
      .where(eq(jobs.id, job.id));
    await this.recordEvent(tx, {
      jobId: job.id,
      fromStatus: job.status,
      toStatus,
      actorType: JobActor.WORKER,
      actorId,
      metadata: { otpKind: field === 'startOtp' ? 'start' : 'complete' },
    });
  }

  private async assertWorkerDb(
    job: { workerId: string },
    workerUserId: string,
  ): Promise<void> {
    const worker = await this.db()
      .select({ id: workers.id })
      .from(workers)
      .where(eq(workers.userId, workerUserId))
      .limit(1)
      .then((rows) => rows[0]);
    if (!worker || worker.id !== job.workerId) {
      throw new NotFoundError('Job not found');
    }
  }

  private remainingSeconds(expiresAt: Date | null): number {
    if (!expiresAt) return 0;
    return Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  }

  /** J08 — running average after a new rating. */
  private async recalcRating(tx: Tx, workerId: string) {
    const [row] = await tx
      .select({
        avg: sql<number>`round(avg(${ratings.stars}), 2)`,
        cnt: sql<number>`count(*)`,
      })
      .from(ratings)
      .where(eq(ratings.workerId, workerId));
    await tx
      .update(workers)
      .set({
        ratingAvg: Number(row?.avg ?? 0),
        ratingCount: Number(row?.cnt ?? 0),
      })
      .where(eq(workers.id, workerId));
  }
}

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new ValidationError(
      'Invalid input data',
      parsed.error.issues.map((issue) => ({
        field: issue.path.join('.') || '(body)',
        message: issue.message,
      })),
    );
  }
  return parsed.data;
}
