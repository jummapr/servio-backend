import 'reflect-metadata';
import { Injectable, Logger } from '@nestjs/common';
import { and, eq, isNull, lt, lte, or } from 'drizzle-orm';
import { DrizzleService } from '../db/drizzle.service';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import {
  jobs,
  jobStatusEvents,
  requests,
  workerLocations,
  workers,
} from '../db/index';
import { CatalogService } from '../catalog/catalog.service';
import { RequestsService } from '../requests/requests.service';
import { NotificationsService } from '../notifications/notifications.service';
import { JobStatus, JobActor } from '../jobs/job-state';
import { QUOTE_WAIT_MS } from '../jobs/jobs.service';
import { BookingsService } from '../bookings/bookings.service';
import {
  REQUEST_EXPAND_INTERVAL_MS,
  REQUEST_MAX_RADIUS_KM,
  REQUEST_RADIUS_STEP_KM,
  SWEEPER_INTERVAL_MS,
} from './constants';

type Db = NodePgDatabase<typeof schema>;

/**
 * R06/R10 — the DB-sweeper (docs/06: "poll every 30s"; no Redis at MVP —
 * docs/03 §2).
 *
 * Every sweep:
 *  1. expires `searching` requests past their `expires_at` → `expired` (R06)
 *  2. bumps `radius_km` (+1) for requests older than the expand interval that
 *     still have headroom, and re-broadcasts to the larger footprint (R06/R08)
 *  3. marks stale online locations offline (>90s — docs/01 §4.2)
 *  4. after the final radius, if still searching and past a no-match window
 *     → `expired` (graceful dead-end, R10 simplified to expiry)
 * Boot also seeds the catalog once when empty (R01).
 */
@Injectable()
export class SweeperService {
  private readonly logger = new Logger(SweeperService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly catalog: CatalogService,
    private readonly requests: RequestsService,
    private readonly notifications: NotificationsService,
    private readonly bookings: BookingsService,
  ) {}

  private db(): Db {
    return this.drizzle.get();
  }

  /** Starts the 30s loop. Called from the module's onModuleInit. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.sweep().catch((err) => {
        this.logger.error(
          `sweep failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }, SWEEPER_INTERVAL_MS);
    this.timer.unref?.();
    this.logger.log(`sweeper started (every ${SWEEPER_INTERVAL_MS / 1000}s)`);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
      this.logger.log('sweeper stopped');
    }
  }

  /** One full sweep pass. Exposed for tests. */
  async sweep(now = new Date()): Promise<void> {
    await this.catalog.seedIfEmpty();
    await this.expireOverdue(now);
    await this.expandRadii(now);
    await this.expireStaleQuotes(now);
    await this.markStaleOffline(now);
  }

  /** Expire requests past their TTL (no-match dead-end included via R10). */
  private async expireOverdue(now: Date): Promise<void> {
    // Conditional UPDATE ... RETURNING is the atomic gate: a request a worker
    // accepted in the meantime is no longer `searching`, so it is not expired
    // here and its ₹149 advance is not released underneath the new job.
    const overdue = await this.db()
      .update(requests)
      .set({ status: 'expired' })
      .where(
        and(eq(requests.status, 'searching'), lte(requests.expiresAt, now)),
      )
      .returning({
        id: requests.id,
        customerId: requests.customerId,
        title: requests.title,
        directWorkerId: requests.directWorkerId,
      });
    if (overdue.length === 0) return;

    for (const r of overdue) {
      await this.notifications.create({
        userId: r.customerId,
        type: 'request_expired',
        title: 'Request expired',
        body: r.directWorkerId
          ? `"${r.title}" wasn't accepted in time. Try again or pick another pro.`
          : `"${r.title}" found no worker in time. Try again with a wider radius.`,
        data: { requestId: r.id },
      });
      // No worker was found — move the ₹149 advance into the customer wallet.
      await this.bookings.creditForRequest(r.id, 'no_match');
    }
  }

  /** Auto-expand radius (+1 km until cap) and re-broadcast to new candidates. */
  private async expandRadii(now: Date): Promise<void> {
    const cutoff = new Date(now.getTime() - REQUEST_EXPAND_INTERVAL_MS);
    const expandable = await this.db()
      .select({
        id: requests.id,
        serviceId: requests.serviceId,
        lat: requests.lat,
        lng: requests.lng,
        radiusKm: requests.radiusKm,
      })
      .from(requests)
      .where(
        and(
          eq(requests.status, 'searching'),
          isNull(requests.directWorkerId),
          lte(requests.createdAt, cutoff),
          lt(requests.radiusKm, REQUEST_MAX_RADIUS_KM),
        ),
      );
    if (expandable.length === 0) return;

    for (const r of expandable) {
      const next = Math.min(
        Number(r.radiusKm) + REQUEST_RADIUS_STEP_KM,
        REQUEST_MAX_RADIUS_KM,
      );
      await this.db()
        .update(requests)
        .set({ radiusKm: next })
        .where(eq(requests.id, r.id));
      // Re-broadcast; the candidate provider excludes already-offered workers.
      try {
        await this.requests.broadcastToCandidates(
          r.id,
          r.serviceId,
          Number(r.lat),
          Number(r.lng),
          next,
        );
      } catch (err) {
        this.logger.error(
          `expand broadcast failed for ${r.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  /** J02 — quotes waiting >10 min get cancelled (docs/05 §7 side rules). */
  private async expireStaleQuotes(now: Date): Promise<void> {
    const cutoff = new Date(now.getTime() - QUOTE_WAIT_MS);
    const stale = await this.db()
      .select({
        id: jobs.id,
        customerId: jobs.customerId,
        workerId: jobs.workerId,
        requestId: jobs.requestId,
      })
      .from(jobs)
      .where(
        and(
          lt(jobs.createdAt, cutoff),
          or(
            eq(jobs.status, JobStatus.QUOTE_PENDING),
            eq(jobs.status, JobStatus.QUOTE_SUBMITTED),
          ),
        ),
      );
    if (stale.length === 0) return;
    for (const job of stale) {
      await this.db().transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(jobs)
          .where(eq(jobs.id, job.id))
          .for('update')
          .limit(1);
        if (!row) return;
        if (
          row.status !== JobStatus.QUOTE_PENDING &&
          row.status !== JobStatus.QUOTE_SUBMITTED
        ) {
          return;
        }
        await tx
          .update(jobs)
          .set({
            status: JobStatus.CANCELLED,
            cancelledReason: 'quote_timeout',
          })
          .where(eq(jobs.id, job.id));
        await tx.insert(jobStatusEvents).values({
          jobId: job.id,
          fromStatus: row.status,
          toStatus: JobStatus.CANCELLED,
          actorType: JobActor.SYSTEM,
          metadata: { reason: 'quote_timeout' },
        });
      });
      await this.notifications.create({
        userId: job.customerId,
        type: 'quote_expired',
        title: 'Quote window closed',
        body: 'No quote was approved in time — the request is closed.',
        data: { jobId: job.id },
      });
      // The worker's card moves out of "Waiting on the customer" the moment
      // the sweeper closes the job, so they do not keep waiting on a dead
      // quote window.
      const worker = await this.db()
        .select({ userId: workers.userId })
        .from(workers)
        .where(eq(workers.id, job.workerId))
        .limit(1)
        .then((rows) => rows[0] ?? null);
      if (worker) {
        await this.notifications.create({
          userId: worker.userId,
          type: 'quote_expired',
          title: 'Quote window closed',
          body: 'This job auto-cancelled after 10 minutes without an approved quote.',
          data: { jobId: job.id },
        });
      }
      // Nobody quoted in time — move the advance into the customer wallet.
      await this.bookings.creditForRequest(job.requestId, 'quote_timeout');
    }
  }

  /** "Online but stale (>90s) → treated offline" — enforce on the table. */
  private async markStaleOffline(now: Date): Promise<void> {
    const staleCutoff = new Date(now.getTime() - STALE_OFFLINE_MS);
    const stale = await this.db()
      .select({ workerId: workerLocations.workerId })
      .from(workerLocations)
      .where(
        and(
          eq(workerLocations.isOnline, true),
          lt(workerLocations.updatedAt, staleCutoff),
        ),
      );
    if (stale.length === 0) return;
    await this.db()
      .update(workerLocations)
      .set({ isOnline: false, updatedAt: now })
      .where(
        and(
          eq(workerLocations.isOnline, true),
          lt(workerLocations.updatedAt, staleCutoff),
        ),
      );
  }
}

/** Worker presence staleness — must match PRESENCE_STALE_MS in matching. */
export const STALE_OFFLINE_MS = 90_000;
