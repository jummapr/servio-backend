import 'reflect-metadata';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, gt, inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import {
  addresses,
  broadcasts,
  chatMessages,
  jobStatusEvents,
  jobs,
  notifications,
  requestOffers,
  requests,
  services,
  user,
  workerLocations,
  workerSkills,
  workers,
} from '../db/index';
import { DrizzleService } from '../db/drizzle.service';
import { CONFIG, LOGGER } from '../config/config.module';
import type { AppConfig } from '../config/config';
import type { Logger } from 'pino';
import { ConvexService } from './convex.service';

type Db = NodePgDatabase<typeof schema>;

/** Mirrors `QUOTE_WAIT_MS` in jobs.service.ts (quote window shown to clients). */
const QUOTE_WAIT_MS = 10 * 60_000;

/** Convex optional fields reject `null`; PostgreSQL optional columns use null. */
function optional<T>(value: T | null | undefined): T | undefined {
  return value === null || value === undefined ? undefined : value;
}

function ms(value: Date | null | undefined): number | undefined {
  return value ? value.getTime() : undefined;
}

function msRequired(value: Date): number {
  return value.getTime();
}

function stringRecord(
  value: Record<string, unknown> | null | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value ?? {})) {
    if (entry === null || entry === undefined) continue;
    out[key] = typeof entry === 'string' ? entry : JSON.stringify(entry);
  }
  return out;
}

function stringArray(value: string[] | null | undefined): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

/**
 * Maps committed PostgreSQL rows to the Convex projection.
 *
 * This service is deliberately the only writer of the live projection. It is
 * called by `ConvexSyncListener` (database triggers) and by the backfill
 * script, so both paths produce byte-identical documents and retries are safe.
 */
@Injectable()
export class ConvexSyncService {
  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly drizzle: DrizzleService,
    private readonly convex: ConvexService,
  ) {}

  private db(): Db {
    return this.drizzle.get();
  }

  private args(extra: Record<string, unknown>): Record<string, unknown> {
    return {
      internalSecret: this.config.convex.internalSecret,
      ...extra,
    };
  }

  /**
   * Route a trigger notification to its mapper. `id` is the row's primary key
   * (for `worker_locations` the trigger passes `worker_id`).
   */
  async syncTable(table: string, id: string): Promise<void> {
    if (!this.convex.enabled) return;
    switch (table) {
      case 'workers':
        await this.syncWorker(id);
        await this.syncWorkerLocation(id);
        return;
      case 'worker_skills': {
        const [row] = await this.db()
          .select({ workerId: workerSkills.workerId })
          .from(workerSkills)
          .where(eq(workerSkills.id, id))
          .limit(1);
        if (!row) return;
        await this.syncWorker(row.workerId);
        await this.syncWorkerLocation(row.workerId);
        return;
      }
      case 'worker_locations':
        await this.syncWorkerLocation(id);
        return;
      case 'requests':
        await this.syncRequest(id);
        await this.syncOffersForRequest(id);
        return;
      case 'request_offers':
        await this.syncOffer(id);
        return;
      case 'jobs':
        await this.syncJob(id);
        return;
      case 'job_status_events':
        await this.syncJobStatusEvent(id);
        return;
      case 'chat_messages':
        await this.syncChatMessage(id);
        return;
      case 'notifications':
        await this.syncNotification(id);
        return;
      case 'broadcasts':
        await this.syncBroadcast(id);
        return;
      default:
        this.logger.warn({ table }, 'Unknown Convex sync table');
    }
  }

  async syncWorker(workerId: string): Promise<void> {
    if (!this.convex.enabled) return;
    const db = this.db();
    const [worker] = await db
      .select()
      .from(workers)
      .where(eq(workers.id, workerId))
      .limit(1);
    if (!worker) return;

    const skills = await db
      .select({
        serviceId: workerSkills.serviceId,
        isActive: workerSkills.isActive,
        yearsExperience: workerSkills.yearsExperience,
        serviceName: services.name,
        serviceSlug: services.slug,
      })
      .from(workerSkills)
      .innerJoin(services, eq(services.id, workerSkills.serviceId))
      .where(eq(workerSkills.workerId, workerId));

    const activeSkills = skills.filter((skill) => skill.isActive);

    await this.convex.mutate('sync:upsertWorker', {
      internalSecret: this.config.convex.internalSecret,
      worker: {
        legacyId: worker.id,
        userId: worker.userId,
        fullName: optional(worker.fullName),
        city: optional(worker.city),
        kycStatus: worker.kycStatus,
        kycReason: optional(worker.kycReason),
        ratingAvg: Number(worker.ratingAvg ?? 0),
        ratingCount: worker.ratingCount,
        jobsCompleted: worker.jobsCompleted,
        status: worker.status,
        skills: skills.map((skill) => ({
          serviceId: skill.serviceId,
          serviceName: optional(skill.serviceName),
          serviceSlug: optional(skill.serviceSlug),
          isActive: skill.isActive,
          yearsExperience: skill.yearsExperience,
        })),
        serviceIds: activeSkills.map((skill) => skill.serviceId),
        updatedAt: msRequired(worker.updatedAt),
      },
    });
  }

  async syncWorkerLocation(workerId: string): Promise<void> {
    if (!this.convex.enabled) return;
    const db = this.db();
    const [location] = await db
      .select()
      .from(workerLocations)
      .where(eq(workerLocations.workerId, workerId))
      .limit(1);
    if (!location) return;

    const [worker] = await db
      .select()
      .from(workers)
      .where(eq(workers.id, workerId))
      .limit(1);
    if (!worker) return;

    const skillRows = await db
      .select({
        serviceId: workerSkills.serviceId,
        isActive: workerSkills.isActive,
      })
      .from(workerSkills)
      .where(eq(workerSkills.workerId, workerId));

    const currentJob = await db
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          eq(jobs.workerId, workerId),
          inArray(jobs.status, [
            'quote_pending',
            'quote_submitted',
            'quote_approved',
            'start_pending',
            'in_progress',
            'completion_pending',
          ]),
        ),
      )
      .limit(1);

    await this.convex.mutate('sync:upsertWorkerLocation', {
      internalSecret: this.config.convex.internalSecret,
      location: {
        workerId: worker.id,
        workerUserId: worker.userId,
        fullName: optional(worker.fullName),
        city: optional(worker.city),
        lat: Number(location.lat),
        lng: Number(location.lng),
        latBucket: Math.floor(Number(location.lat) * 10),
        label: optional(location.label),
        placeId: optional(location.placeId),
        placeKind: optional(location.placeKind),
        area: optional(location.area),
        source: location.source,
        isOnline: location.isOnline,
        kycStatus: worker.kycStatus,
        workerStatus: worker.status,
        ratingAvg: Number(worker.ratingAvg ?? 0),
        ratingCount: worker.ratingCount,
        serviceIds: skillRows
          .filter((skill) => skill.isActive)
          .map((skill) => skill.serviceId),
        currentJobId: optional(currentJob[0]?.id),
        updatedAt: msRequired(location.updatedAt),
      },
    });
  }

  async syncRequest(requestId: string): Promise<void> {
    if (!this.convex.enabled) return;
    const db = this.db();
    const [row] = await db
      .select({
        request: requests,
        customerName: user.name,
        serviceName: services.name,
        serviceSlug: services.slug,
        addressLabel: addresses.label,
        addressLine1: addresses.line1,
        addressLine2: addresses.line2,
        addressCity: addresses.city,
        addressPincode: addresses.pincode,
      })
      .from(requests)
      .leftJoin(user, eq(user.id, requests.customerId))
      .innerJoin(services, eq(services.id, requests.serviceId))
      .leftJoin(addresses, eq(addresses.id, requests.addressId))
      .where(eq(requests.id, requestId))
      .limit(1);
    if (!row) return;

    const offerRows = await db
      .select({ id: requestOffers.id })
      .from(requestOffers)
      .where(eq(requestOffers.requestId, requestId));

    let directWorkerUserId: string | undefined;
    if (row.request.directWorkerId) {
      const [direct] = await db
        .select({ userId: workers.userId })
        .from(workers)
        .where(eq(workers.id, row.request.directWorkerId))
        .limit(1);
      directWorkerUserId = direct?.userId;
    }

    await this.convex.mutate('sync:upsertRequest', {
      internalSecret: this.config.convex.internalSecret,
      request: {
        legacyId: row.request.id,
        customerId: row.request.customerId,
        customerName: optional(row.customerName),
        serviceId: row.request.serviceId,
        serviceName: optional(row.serviceName),
        serviceSlug: optional(row.serviceSlug),
        title: row.request.title,
        description: optional(row.request.description),
        photos: stringArray(row.request.photos),
        answers: stringRecord(row.request.answers),
        addressId: optional(row.request.addressId),
        addressLabel: optional(row.addressLabel),
        addressLine1: optional(row.addressLine1),
        addressLine2: optional(row.addressLine2),
        addressCity: optional(row.addressCity),
        addressPincode: optional(row.addressPincode),
        lat: Number(row.request.lat),
        lng: Number(row.request.lng),
        status: row.request.status,
        radiusKm: Number(row.request.radiusKm),
        cancellationReason: optional(row.request.cancellationReason),
        directWorkerId: optional(row.request.directWorkerId),
        directWorkerUserId,
        offerCount: offerRows.length,
        expiresAt: msRequired(row.request.expiresAt),
        createdAt: msRequired(row.request.createdAt),
        updatedAt: msRequired(row.request.updatedAt),
      },
    });
  }

  async syncOffersForRequest(requestId: string): Promise<void> {
    if (!this.convex.enabled) return;
    const rows = await this.db()
      .select({ id: requestOffers.id })
      .from(requestOffers)
      .where(eq(requestOffers.requestId, requestId));
    for (const row of rows) await this.syncOffer(row.id);
  }

  async syncOffer(offerId: string): Promise<void> {
    if (!this.convex.enabled) return;
    const [row] = await this.db()
      .select({
        offer: requestOffers,
        request: requests,
        workerUserId: workers.userId,
        customerName: user.name,
        serviceName: services.name,
        serviceSlug: services.slug,
        addressLabel: addresses.label,
        addressLine1: addresses.line1,
        addressLine2: addresses.line2,
        addressCity: addresses.city,
        addressPincode: addresses.pincode,
      })
      .from(requestOffers)
      .innerJoin(requests, eq(requests.id, requestOffers.requestId))
      .innerJoin(workers, eq(workers.id, requestOffers.workerId))
      .innerJoin(services, eq(services.id, requests.serviceId))
      .leftJoin(user, eq(user.id, requests.customerId))
      .leftJoin(addresses, eq(addresses.id, requests.addressId))
      .where(eq(requestOffers.id, offerId))
      .limit(1);
    if (!row) return;

    await this.convex.mutate('sync:upsertOffers', {
      internalSecret: this.config.convex.internalSecret,
      offers: [
        {
          legacyId: row.offer.id,
          requestLegacyId: row.request.id,
          requestTitle: row.request.title,
          requestDescription: optional(row.request.description),
          requestPhotos: stringArray(row.request.photos),
          requestAnswers: stringRecord(row.request.answers),
          serviceId: row.request.serviceId,
          serviceName: optional(row.serviceName),
          serviceSlug: optional(row.serviceSlug),
          customerId: row.request.customerId,
          customerName: optional(row.customerName),
          workerId: row.offer.workerId,
          workerUserId: row.workerUserId,
          status: row.offer.status,
          sentAt: msRequired(row.offer.sentAt),
          expiresAt: msRequired(row.request.expiresAt),
          directWorkerId: optional(row.request.directWorkerId),
          lat: Number(row.request.lat),
          lng: Number(row.request.lng),
          addressLabel: optional(row.addressLabel),
          addressLine1: optional(row.addressLine1),
          addressLine2: optional(row.addressLine2),
          addressCity: optional(row.addressCity),
          addressPincode: optional(row.addressPincode),
          createdAt: msRequired(row.offer.sentAt),
        },
      ],
    });
  }

  async syncJob(jobId: string): Promise<void> {
    if (!this.convex.enabled) return;
    const [row] = await this.db()
      .select({
        job: jobs,
        request: requests,
        serviceName: services.name,
        serviceSlug: services.slug,
        customerName: user.name,
        customerImage: user.image,
        workerName: workers.fullName,
        workerUserId: workers.userId,
        addressLabel: addresses.label,
        addressLine1: addresses.line1,
        addressLine2: addresses.line2,
        addressCity: addresses.city,
        addressPincode: addresses.pincode,
      })
      .from(jobs)
      .innerJoin(requests, eq(requests.id, jobs.requestId))
      .innerJoin(services, eq(services.id, jobs.serviceId))
      .innerJoin(workers, eq(workers.id, jobs.workerId))
      .leftJoin(user, eq(user.id, jobs.customerId))
      .leftJoin(addresses, eq(addresses.id, requests.addressId))
      .where(eq(jobs.id, jobId))
      .limit(1);
    if (!row) return;

    await this.convex.mutate('sync:upsertJob', {
      internalSecret: this.config.convex.internalSecret,
      job: {
        legacyId: row.job.id,
        requestLegacyId: row.job.requestId,
        customerId: row.job.customerId,
        customerName: optional(row.customerName),
        customerImage: optional(row.customerImage),
        workerId: row.job.workerId,
        workerUserId: row.workerUserId,
        workerName: optional(row.workerName),
        serviceId: row.job.serviceId,
        serviceName: optional(row.serviceName),
        serviceSlug: optional(row.serviceSlug),
        status: row.job.status,
        quotePaisa: optional(row.job.quotePaisa),
        quoteNote: optional(row.job.quoteNote),
        quoteDurationMin: optional(row.job.quoteDurationMin),
        labourPaisa: optional(row.job.labourPaisa),
        materialsPaisa: optional(row.job.materialsPaisa),
        paymentMethod: optional(row.job.paymentMethod),
        cancelledReason: optional(row.job.cancelledReason),
        requestTitle: row.request.title,
        requestDescription: optional(row.request.description),
        requestPhotos: stringArray(row.request.photos),
        requestAnswers: stringRecord(row.request.answers),
        lat: Number(row.request.lat),
        lng: Number(row.request.lng),
        addressLabel: optional(row.addressLabel),
        addressLine1: optional(row.addressLine1),
        addressLine2: optional(row.addressLine2),
        addressCity: optional(row.addressCity),
        addressPincode: optional(row.addressPincode),
        quoteExpiresAt: row.job.createdAt.getTime() + QUOTE_WAIT_MS,
        startedAt: ms(row.job.startedAt),
        completedAt: ms(row.job.completedAt),
        createdAt: msRequired(row.job.createdAt),
        updatedAt: msRequired(row.job.updatedAt),
      },
    });
  }

  async syncJobStatusEvent(eventId: string): Promise<void> {
    if (!this.convex.enabled) return;
    const numericId = Number(eventId);
    if (!Number.isFinite(numericId)) return;
    const [row] = await this.db()
      .select()
      .from(jobStatusEvents)
      .where(eq(jobStatusEvents.id, numericId))
      .limit(1);
    if (!row) return;

    await this.convex.mutate('sync:appendJobStatusEvent', {
      internalSecret: this.config.convex.internalSecret,
      event: {
        legacyId: String(row.id),
        jobLegacyId: row.jobId,
        fromStatus: optional(row.fromStatus),
        toStatus: row.toStatus,
        actorType: row.actorType,
        actorId: optional(row.actorId),
        metadata: row.metadata ?? {},
        createdAt: msRequired(row.createdAt),
      },
    });
  }

  async syncChatMessage(messageId: string): Promise<void> {
    if (!this.convex.enabled) return;
    const [row] = await this.db()
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.id, messageId))
      .limit(1);
    if (!row) return;

    await this.convex.mutate('sync:upsertChatMessage', {
      internalSecret: this.config.convex.internalSecret,
      message: {
        legacyId: row.id,
        jobLegacyId: row.jobId,
        senderId: row.senderId,
        text: row.text,
        readAt: ms(row.readAt),
        createdAt: msRequired(row.createdAt),
      },
    });
  }

  async syncNotification(notificationId: string): Promise<void> {
    if (!this.convex.enabled) return;
    const [row] = await this.db()
      .select()
      .from(notifications)
      .where(eq(notifications.id, notificationId))
      .limit(1);
    if (!row) return;

    await this.convex.mutate('sync:upsertNotification', {
      internalSecret: this.config.convex.internalSecret,
      notification: {
        legacyId: row.id,
        userId: row.userId,
        type: row.type,
        title: row.title,
        body: optional(row.body),
        data: row.data ?? {},
        readAt: ms(row.readAt),
        createdAt: msRequired(row.createdAt),
      },
    });
  }

  async syncBroadcast(broadcastId: string): Promise<void> {
    if (!this.convex.enabled) return;
    const [row] = await this.db()
      .select()
      .from(broadcasts)
      .where(eq(broadcasts.id, broadcastId))
      .limit(1);
    if (!row) return;

    await this.convex.mutate('sync:upsertBroadcast', {
      internalSecret: this.config.convex.internalSecret,
      broadcast: {
        legacyId: row.id,
        audience: row.audience,
        city: optional(row.city),
        serviceId: optional(row.serviceId),
        title: row.title,
        body: row.body,
        type: row.type,
        recipientCount: row.recipientCount,
        createdAt: msRequired(row.createdAt),
      },
    });
  }

  /**
   * Backfill every row of one table. Used by `npm run convex:backfill`; the
   * per-row mappers above keep it identical to the live trigger path.
   */
  async backfill(
    table:
      | 'workers'
      | 'worker_locations'
      | 'requests'
      | 'request_offers'
      | 'jobs'
      | 'job_status_events'
      | 'chat_messages'
      | 'notifications'
      | 'broadcasts',
    batchSize = 250,
  ): Promise<number> {
    if (!this.convex.enabled) {
      this.logger.warn('Convex backfill skipped: sync is not configured');
      return 0;
    }
    let lastId: string | number | undefined;
    let total = 0;

    for (;;) {
      const rows = await this.readBatch(table, lastId, batchSize);
      if (rows.length === 0) break;
      for (const row of rows) {
        await this.syncTable(table, String(row.id));
        total += 1;
        lastId = row.id;
      }
      this.logger.info({ table, total }, 'Convex backfill progress');
      if (rows.length < batchSize) break;
    }
    return total;
  }

  private async readBatch(
    table:
      | 'workers'
      | 'worker_locations'
      | 'requests'
      | 'request_offers'
      | 'jobs'
      | 'job_status_events'
      | 'chat_messages'
      | 'notifications'
      | 'broadcasts',
    after: string | number | undefined,
    limit: number,
  ): Promise<Array<{ id: string | number }>> {
    const db = this.db();
    // Keyset pagination keeps the backfill O(n) and stable while the API is
    // still writing. UUID tables sort by their uuid; bigserial by number.
    switch (table) {
      case 'workers':
        return db
          .select({ id: workers.id })
          .from(workers)
          .where(
            after === undefined ? undefined : gt(workers.id, String(after)),
          )
          .orderBy(asc(workers.id))
          .limit(limit);
      case 'worker_locations':
        return db
          .select({ id: workerLocations.workerId })
          .from(workerLocations)
          .where(
            after === undefined
              ? undefined
              : gt(workerLocations.workerId, String(after)),
          )
          .orderBy(asc(workerLocations.workerId))
          .limit(limit);
      case 'requests':
        return db
          .select({ id: requests.id })
          .from(requests)
          .where(
            after === undefined ? undefined : gt(requests.id, String(after)),
          )
          .orderBy(asc(requests.id))
          .limit(limit);
      case 'request_offers':
        return db
          .select({ id: requestOffers.id })
          .from(requestOffers)
          .where(
            after === undefined
              ? undefined
              : gt(requestOffers.id, String(after)),
          )
          .orderBy(asc(requestOffers.id))
          .limit(limit);
      case 'jobs':
        return db
          .select({ id: jobs.id })
          .from(jobs)
          .where(after === undefined ? undefined : gt(jobs.id, String(after)))
          .orderBy(asc(jobs.id))
          .limit(limit);
      case 'job_status_events':
        return db
          .select({ id: jobStatusEvents.id })
          .from(jobStatusEvents)
          .where(
            after === undefined
              ? undefined
              : gt(jobStatusEvents.id, Number(after)),
          )
          .orderBy(asc(jobStatusEvents.id))
          .limit(limit);
      case 'chat_messages':
        return db
          .select({ id: chatMessages.id })
          .from(chatMessages)
          .where(
            after === undefined
              ? undefined
              : gt(chatMessages.id, String(after)),
          )
          .orderBy(asc(chatMessages.id))
          .limit(limit);
      case 'notifications':
        return db
          .select({ id: notifications.id })
          .from(notifications)
          .where(
            after === undefined
              ? undefined
              : gt(notifications.id, String(after)),
          )
          .orderBy(asc(notifications.id))
          .limit(limit);
      case 'broadcasts':
        return db
          .select({ id: broadcasts.id })
          .from(broadcasts)
          .where(
            after === undefined ? undefined : gt(broadcasts.id, String(after)),
          )
          .orderBy(asc(broadcasts.id))
          .limit(limit);
    }
  }
}
