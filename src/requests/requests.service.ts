import 'reflect-metadata';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, count, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { BookingsService } from '../bookings/bookings.service';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import {
  addresses,
  requestOffers,
  requests,
  serviceQuestions,
  workerSkills,
  workers,
} from '../db/index';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../common/errors';
import { CANDIDATE_PROVIDER } from '../matching/candidate-provider.interface';
import type { CandidateProvider } from '../matching/candidate-provider.interface';
import { NotificationsService } from '../notifications/notifications.service';
import { CatalogService } from '../catalog/catalog.service';
import { DrizzleService } from '../db/drizzle.service';
import { FlagGuardService } from '../admin/flag-guard.service';
import {
  OFFER_BROADCAST_LIMIT,
  REQUEST_START_RADIUS_KM,
  REQUEST_TTL_MINUTES,
} from '../matching/constants';

type Db = NodePgDatabase<typeof schema>;

export const createRequestSchema = z.object({
  serviceId: z.string().uuid(),
  /** Paid booking advance (₹149). Mandatory while booking_fee_enabled is on. */
  bookingPaymentId: z.string().uuid().optional(),
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).optional().nullable(),
  photos: z.array(z.string().min(1).max(500)).max(10).optional(),
  answers: z.record(z.string().max(200), z.string().max(1000)).optional(),
  addressId: z.string().uuid().optional(),
  /** Direct booking — offer the request to this pro only. */
  workerId: z.string().uuid().optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

export type CreateRequestInput = z.infer<typeof createRequestSchema>;

export const REQUEST_STATUSES = [
  'searching',
  'accepted',
  'expired',
  'cancelled',
] as const;

/**
 * R03–R09 — the customer request pipeline and the offer fan-out saga.
 *
 * `create` validates wizard answers (R02), resolves coordinates (direct pin
 * or the saved address), inserts the `searching` request with a TTL, then
 * fires the candidate broadcast as a background saga so the customer's create
 * never waits on matching. The sweeper re-invokes `broadcastToCandidates`
 * when the request's radius expands (R06/R08).
 */
@Injectable()
export class RequestsService {
  private readonly logger = new Logger(RequestsService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly catalog: CatalogService,
    private readonly notifications: NotificationsService,
    @Inject(CANDIDATE_PROVIDER) private readonly candidates: CandidateProvider,
    private readonly flagGuard: FlagGuardService,
    private readonly bookings: BookingsService,
  ) {}

  get db(): Db {
    return this.drizzle.get();
  }

  /** R02 — validate wizard answers against the service's questions. */
  async validateAnswers(
    serviceId: string,
    answers: Record<string, unknown> | undefined,
  ): Promise<void> {
    const questions = await this.db
      .select()
      .from(serviceQuestions)
      .where(eq(serviceQuestions.serviceId, serviceId));
    if (questions.length === 0) return;

    const details: Array<{ field: string; message: string }> = [];
    for (const question of questions) {
      const value = answers?.[question.id];
      if (question.required && (value === undefined || value === '')) {
        details.push({
          field: `answers.${question.id}`,
          message: `"${question.question}" is required`,
        });
        continue;
      }
      if (value !== undefined && typeof value !== 'string') {
        details.push({
          field: `answers.${question.id}`,
          message: 'answer must be a string',
        });
        continue;
      }
      if (question.inputType === 'select' && value) {
        const options = question.options ?? [];
        if (!options.includes(value)) {
          details.push({
            field: `answers.${question.id}`,
            message: `must be one of: ${options.join(', ')}`,
          });
        }
      }
    }
    if (details.length > 0) {
      throw new ValidationError('Invalid wizard answers', details);
    }
  }

  /** R03 — create the request (status `searching`) and fire the broadcast saga. */
  async create(userId: string, input: CreateRequestInput, now = new Date()) {
    await this.flagGuard.assertOn('requests_enabled');
    const dto = parseOrThrow(createRequestSchema, input);
    await this.catalog.getActive(dto.serviceId);
    await this.validateAnswers(dto.serviceId, dto.answers);
    await this.assertDirectWorker(dto.workerId, dto.serviceId);

    // The ₹149 advance is mandatory while the kill switch is on. A supplied
    // booking is always claimed, even if the flag was flipped off mid-flight.
    const bookingRequired = await this.flagGuard.isOn('booking_fee_enabled');
    if (bookingRequired && !dto.bookingPaymentId) {
      throw new ValidationError(
        `A paid booking advance of ₹${(this.bookings.feePaisa / 100).toFixed(2)} is required to book`,
        [
          {
            field: 'bookingPaymentId',
            message:
              'pay the booking advance first (POST /api/v1/bookings/payment/online)',
          },
        ],
      );
    }

    const coords = await this.resolveCoordinates(userId, dto);
    const expiresAt = new Date(now.getTime() + REQUEST_TTL_MINUTES * 60_000);

    const row = await this.db.transaction(async (tx) => {
      const [created] = await tx
        .insert(requests)
        .values({
          customerId: userId,
          serviceId: dto.serviceId,
          title: dto.title,
          description: dto.description ?? null,
          photos: dto.photos ?? [],
          answers: dto.answers ?? {},
          addressId: dto.addressId ?? null,
          directWorkerId: dto.workerId ?? null,
          lat: coords.lat,
          lng: coords.lng,
          status: 'searching',
          radiusKm: REQUEST_START_RADIUS_KM,
          expiresAt,
        })
        .returning();
      if (!created) throw new Error('failed to create request');

      // Claiming inside the same transaction guarantees the advance can never
      // be attached to two requests — a failed claim rolls the request back.
      if (dto.bookingPaymentId) {
        await this.bookings.claimForRequestWithinTx(
          tx,
          userId,
          dto.bookingPaymentId,
          created.id,
        );
      }
      return created;
    });
    if (!row) throw new Error('failed to create request');

    if (dto.workerId) {
      // A direct booking has exactly one recipient: no broadcast, no radius
      // expansion (the sweeper skips direct requests). The single offer is
      // awaited so the tracking screen can show "1 pro notified" immediately.
      await this.offerDirect(row.id, dto.workerId);
    } else {
      // Broker-and-forget: the customer's 201 must not wait on candidate math.
      // Failures are logged (the sweeper's radius-expansion re-broadcast is
      // the retry path) instead of surfacing as an unhandled rejection.
      void this.broadcastToCandidates(
        row.id,
        row.serviceId,
        row.lat,
        row.lng,
        row.radiusKm,
      ).catch((err) => {
        this.logger.error(
          `initial broadcast failed for request ${row.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }

    return this.get(row.id, userId);
  }

  /** R08 — find candidates, record `sent` offers, notify each worker. */
  async broadcastToCandidates(
    requestId: string,
    serviceId: string,
    lat: number,
    lng: number,
    radiusKm: number,
  ) {
    // A direct request is never widened to other pros — the customer chose one.
    const [target] = await this.db
      .select({ directWorkerId: requests.directWorkerId })
      .from(requests)
      .where(eq(requests.id, requestId))
      .limit(1);
    if (target?.directWorkerId) return [];

    const candidates = await this.candidates.findCandidates({
      serviceId,
      lat,
      lng,
      radiusKm,
      requestId,
      limit: OFFER_BROADCAST_LIMIT,
    });
    if (candidates.length === 0) return [];

    const rows = await this.db
      .insert(requestOffers)
      .values(
        candidates.map((c) => ({
          requestId,
          workerId: c.workerId,
          status: 'sent',
        })),
      )
      .returning();

    for (const c of candidates) {
      await this.notifications.create({
        userId: c.workerUserId,
        type: 'request_new',
        title: 'New request nearby',
        body: `A service request near you is waiting — tap to view.`,
        data: { requestId, distanceM: Math.round(c.distanceM) },
      });
    }
    return rows;
  }

  /** R04 — the customer's request history with pagination + status filter. */
  async listForCustomer(
    userId: string,
    filters: { status?: string; page: number; limit: number },
  ) {
    const conditions = [eq(requests.customerId, userId)];
    if (filters.status) {
      const status = String(filters.status);
      if (!(REQUEST_STATUSES as readonly string[]).includes(status)) {
        throw new ValidationError('Unknown status filter', [
          {
            field: 'status',
            message: `allowed: ${REQUEST_STATUSES.join(', ')}`,
          },
        ]);
      }
      conditions.push(eq(requests.status, status));
    }
    const where = and(...conditions);
    const [totalRow] = await this.db
      .select({ count: count() })
      .from(requests)
      .where(where);
    const total = Number(totalRow?.count ?? 0);

    const rows = await this.db
      .select()
      .from(requests)
      .where(where)
      .orderBy(desc(requests.createdAt))
      .limit(filters.limit)
      .offset((Math.max(filters.page, 1) - 1) * filters.limit);

    const page = Math.max(filters.page, 1);
    const totalPages = Math.ceil(total / filters.limit);
    return {
      data: rows,
      pagination: {
        page,
        limit: filters.limit,
        total,
        totalPages,
        hasNext: page < totalPages,
      },
    };
  }

  /** R04 — request detail: the owner sees the request + the offers broadcast. */
  async get(requestId: string, userId: string) {
    const row = await this.db
      .select()
      .from(requests)
      .where(eq(requests.id, requestId))
      .limit(1)
      .then((rows) => rows[0]);
    if (!row) throw new NotFoundError('Request not found');
    if (row.customerId !== userId) {
      throw new NotFoundError('Request not found');
    }
    const offers = await this.db
      .select()
      .from(requestOffers)
      .where(eq(requestOffers.requestId, requestId));
    const booking = await this.bookings.getForRequest(requestId);
    const directWorker = row.directWorkerId
      ? await this.db
          .select({
            id: workers.id,
            fullName: workers.fullName,
            ratingAvg: workers.ratingAvg,
            ratingCount: workers.ratingCount,
            jobsCompleted: workers.jobsCompleted,
          })
          .from(workers)
          .where(eq(workers.id, row.directWorkerId))
          .limit(1)
          .then((rows) => rows[0] ?? null)
      : null;
    return { ...row, offers, booking, directWorker };
  }

  /** R05 — cancel while `searching` (pre-match cancellation with reason). */
  async cancel(requestId: string, userId: string, reason?: string) {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(requests)
        .where(eq(requests.id, requestId))
        .limit(1);
      if (!row || row.customerId !== userId) {
        throw new NotFoundError('Request not found');
      }
      if (row.status !== 'searching') {
        throw new ConflictError(
          `Cannot cancel a request in status "${row.status}"`,
        );
      }
      await tx
        .update(requests)
        .set({ status: 'cancelled', cancellationReason: reason ?? null })
        .where(eq(requests.id, requestId));
      // Cancelling while matching means no worker was ever connected, so the
      // ₹149 advance is moved into the customer wallet.
      const booking = await this.bookings.creditForRequestWithinTx(
        tx,
        requestId,
        'customer_cancelled',
      );
      return {
        id: requestId,
        status: 'cancelled',
        bookingForfeited: false,
        bookingReleased: false,
        bookingCredited: Boolean(booking),
        bookingCreditedPaisa: booking ? Number(booking.amountPaisa) : 0,
        bookingFeePaisa: booking ? Number(booking.amountPaisa) : 0,
      };
    });
  }

  /** Direct booking — the target must be a live, verified pro for this trade. */
  private async assertDirectWorker(
    workerId: string | undefined,
    serviceId: string,
  ): Promise<void> {
    if (!workerId) return;
    const [worker] = await this.db
      .select({
        id: workers.id,
        status: workers.status,
        kycStatus: workers.kycStatus,
      })
      .from(workers)
      .where(eq(workers.id, workerId))
      .limit(1);
    if (
      !worker ||
      worker.status !== 'active' ||
      worker.kycStatus !== 'approved'
    ) {
      throw new NotFoundError('Worker not found');
    }
    const [skill] = await this.db
      .select({ id: workerSkills.id })
      .from(workerSkills)
      .where(
        and(
          eq(workerSkills.workerId, workerId),
          eq(workerSkills.serviceId, serviceId),
          eq(workerSkills.isActive, true),
        ),
      )
      .limit(1);
    if (!skill) {
      throw new ValidationError(
        'This pro does not offer the selected service',
        [
          {
            field: 'workerId',
            message: 'worker has no active skill for this service',
          },
        ],
      );
    }
  }

  /** Offer a request to exactly one pro and notify them. */
  private async offerDirect(
    requestId: string,
    workerId: string,
  ): Promise<void> {
    const [worker] = await this.db
      .select({ userId: workers.userId })
      .from(workers)
      .where(eq(workers.id, workerId))
      .limit(1);
    if (!worker) return;

    const existing = await this.db
      .select({ id: requestOffers.id })
      .from(requestOffers)
      .where(
        and(
          eq(requestOffers.requestId, requestId),
          eq(requestOffers.workerId, workerId),
        ),
      )
      .limit(1);
    if (existing.length === 0) {
      await this.db
        .insert(requestOffers)
        .values({ requestId, workerId, status: 'sent' });
    }

    await this.notifications.create({
      userId: worker.userId,
      type: 'request_new',
      title: 'Direct booking request',
      body: 'A customer picked you for a job — tap to review it.',
      data: { requestId },
    });
  }

  private async resolveCoordinates(
    userId: string,
    dto: { addressId?: string; lat?: number; lng?: number },
  ) {
    const hasLat = dto.lat !== undefined;
    const hasLng = dto.lng !== undefined;
    if (hasLat !== hasLng) {
      throw new ValidationError('lat and lng must be provided together');
    }
    if (hasLat && hasLng) return { lat: dto.lat!, lng: dto.lng! };
    if (!dto.addressId) {
      throw new ValidationError(
        'Provide lat/lng or addressId (saved address)',
        [
          { field: 'lat', message: 'required when addressId is absent' },
          { field: 'lng', message: 'required when addressId is absent' },
        ],
      );
    }
    const address = await this.db
      .select()
      .from(addresses)
      .where(and(eq(addresses.id, dto.addressId), eq(addresses.userId, userId)))
      .limit(1)
      .then((rows) => rows[0]);
    if (!address) throw new NotFoundError('Address not found');
    return { lat: address.lat, lng: address.lng };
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
