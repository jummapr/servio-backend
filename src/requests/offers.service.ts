import 'reflect-metadata';
import { Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { DrizzleService } from '../db/drizzle.service';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import {
  jobs,
  requestOffers,
  requests,
  workers,
  workerDues,
} from '../db/index';
import { ConflictError, NotFoundError } from '../common/errors';
import { JobStatus } from '../jobs/job-state';
import { NotificationsService } from '../notifications/notifications.service';

type Db = NodePgDatabase<typeof schema>;

export interface AcceptResult {
  requestId: string;
  offerId: string;
  workerId: string;
  accepted: boolean;
}

/**
 * R09 — the single-winner accept path.
 *
 * Concurrency model: the request row is locked `FOR UPDATE` inside a
 * transaction, so two workers accepting the same request serialize; the first
 * one flips `status → accepted` (the winner), everyone else sees the request
 * already taken and their offer becomes `taken_by_other`. This is the
 * no-Redis equivalent of the documented `SETNX request:{id}:accepted`
 * guarantee (docs/01 §4.3).
 *
 * A worker may only accept an offer that was actually sent to them, and only
 * while the request is still `searching`.
 */
@Injectable()
export class OffersService {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly notifications: NotificationsService,
  ) {}

  private db(): Db {
    return this.drizzle.get();
  }

  async accept(offerId: string, workerUserId: string): Promise<AcceptResult> {
    return this.db().transaction(async (tx) => {
      const [offer] = await tx
        .select()
        .from(requestOffers)
        .where(eq(requestOffers.id, offerId))
        .limit(1);
      if (!offer) throw new NotFoundError('Offer not found');

      const worker = await tx
        .select()
        .from(workers)
        .where(eq(workers.userId, workerUserId))
        .limit(1)
        .then((rows) => rows[0]);
      if (!worker || worker.id !== offer.workerId) {
        throw new NotFoundError('Offer not found');
      }
      if (offer.status !== 'sent') {
        throw new ConflictError(
          offer.status === 'taken_by_other'
            ? 'This request was already taken by another worker'
            : `Offer is already ${offer.status}`,
        );
      }

      // W07 — pending-commission gate: a worker with uncleared dues cannot
      // accept new jobs (the enforced anti-bypass stick, docs/00 §5).
      const due = await tx
        .select()
        .from(workerDues)
        .where(eq(workerDues.workerId, worker.id))
        .limit(1)
        .then((rows) => rows[0] ?? null);
      if (due && due.duesPaisa > 0) {
        throw new ConflictError(
          `Pending commission of ₹${(due.duesPaisa / 100).toFixed(2)} — clear dues before accepting new jobs`,
        );
      }

      // Lock the request row — the single-winner gate.
      const [request] = await tx
        .select()
        .from(requests)
        .where(eq(requests.id, offer.requestId))
        .for('update')
        .limit(1);
      if (!request) throw new NotFoundError('Request not found');
      if (request.status !== 'searching') {
        if (request.status === 'accepted') {
          throw new ConflictError(
            'This request was already taken by another worker',
          );
        }
        throw new ConflictError(`Request is ${request.status} — cannot accept`);
      }
      // The sweeper may not have flipped them yet — never accept a request
      // whose TTL has passed (its booking advance is about to be released).
      if (request.expiresAt.getTime() <= Date.now()) {
        throw new ConflictError(
          'Request has expired — it can no longer be accepted',
        );
      }

      // Win: mark the request accepted, this offer the winner, and create the
      // job in `quote_pending` (J01 — the job lifecycle starts here).
      await tx
        .update(requests)
        .set({ status: 'accepted' })
        .where(eq(requests.id, request.id));
      await tx
        .update(requestOffers)
        .set({ status: 'accepted' })
        .where(eq(requestOffers.id, offer.id));
      const [job] = await tx
        .insert(jobs)
        .values({
          requestId: request.id,
          customerId: request.customerId,
          workerId: worker.id,
          serviceId: request.serviceId,
          status: JobStatus.QUOTE_PENDING,
        })
        .returning();

      // Lose: mark every other offer for this request, then notify them.
      const others = await tx
        .select({ id: requestOffers.id, workerId: requestOffers.workerId })
        .from(requestOffers)
        .where(
          and(
            eq(requestOffers.requestId, request.id),
            eq(requestOffers.status, 'sent'),
          ),
        );
      if (others.length > 0) {
        await tx
          .update(requestOffers)
          .set({ status: 'taken_by_other' })
          .where(
            inArray(
              requestOffers.id,
              others.map((o) => o.id),
            ),
          );
      }

      await this.notifications.create({
        userId: workerUserId,
        type: 'request_accepted',
        title: 'You got the job',
        body: `Request "${request.title}" is yours — the customer will be notified.`,
        data: { requestId: request.id },
      });
      await this.notifications.create({
        userId: request.customerId,
        type: 'worker_accepted',
        title: 'A worker accepted your request',
        body: `"${request.title}" — a nearby worker took it.`,
        data: { requestId: request.id, workerId: worker.id },
      });

      return {
        requestId: request.id,
        offerId: offer.id,
        workerId: worker.id,
        jobId: job?.id ?? null,
        accepted: true,
      };
    });
  }

  async decline(offerId: string, workerUserId: string) {
    return this.db().transaction(async (tx) => {
      const [offer] = await tx
        .select()
        .from(requestOffers)
        .where(eq(requestOffers.id, offerId))
        .limit(1);
      if (!offer) throw new NotFoundError('Offer not found');
      const worker = await tx
        .select()
        .from(workers)
        .where(eq(workers.userId, workerUserId))
        .limit(1)
        .then((rows) => rows[0]);
      if (!worker || worker.id !== offer.workerId) {
        throw new NotFoundError('Offer not found');
      }
      if (offer.status !== 'sent') {
        throw new ConflictError(`Offer is already ${offer.status}`);
      }
      await tx
        .update(requestOffers)
        .set({ status: 'declined' })
        .where(eq(requestOffers.id, offer.id));
      return { id: offer.id, status: 'declined' };
    });
  }
}
