import { v } from 'convex/values';
import { mutation } from './_generated/server';
import type { MutationCtx } from './_generated/server';
import { assertInternal } from './lib/auth';
import {
  broadcastValidator,
  chatMessageValidator,
  jobStatusEventValidator,
  jobValidator,
  notificationValidator,
  offerValidator,
  requestValidator,
  workerLocationValidator,
  workerValidator,
} from './lib/validators';

/**
 * NestJS → Convex mirror surface.
 *
 * Every function is a public Convex mutation (Convex internal functions cannot
 * be invoked over HTTP) but requires `CONVEX_INTERNAL_SECRET`; the secret is
 * held only by the API server. Each upsert is idempotent on `legacyId`, so a
 * retried sync can never duplicate a worker, job, offer, message or row.
 */

// Convex's generated table types are intentionally bypassed in this one
// helper: every table in the sync surface shares the same `by_legacy_id`
// index and idempotent upsert contract.
/* eslint-disable @typescript-eslint/no-explicit-any */
async function upsertByLegacyId(
  ctx: MutationCtx,
  table:
    | 'workers'
    | 'requests'
    | 'requestOffers'
    | 'jobs'
    | 'chatMessages'
    | 'notifications'
    | 'broadcasts'
    | 'jobStatusEvents',
  legacyId: string,
  value: { legacyId: string } & Record<string, unknown>,
): Promise<string> {
  const existing = await (ctx.db.query(table as any) as any)
    .withIndex('by_legacy_id', (q: any) => q.eq('legacyId', legacyId))
    .first();
  if (existing) {
    const { legacyId: _ignored, ...patch } = value;
    await ctx.db.patch(existing._id, patch as any);
    return existing._id;
  }
  return await ctx.db.insert(table as any, value as any);
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/**
 * Upsert a worker and refresh the denormalized matching facts on the worker's
 * location row so `matching.candidates` never needs a second table read.
 */
export const upsertWorker = mutation({
  args: {
    internalSecret: v.string(),
    worker: workerValidator,
  },
  handler: async (ctx, { internalSecret, worker }) => {
    assertInternal(internalSecret);
    const id = await upsertByLegacyId(ctx, 'workers', worker.legacyId, worker);

    const location = await ctx.db
      .query('workerLocations')
      .withIndex('by_worker_id', (q) => q.eq('workerId', worker.legacyId))
      .first();
    if (location) {
      await ctx.db.patch(location._id, {
        fullName: worker.fullName,
        city: worker.city,
        kycStatus: worker.kycStatus,
        workerStatus: worker.status,
        ratingAvg: worker.ratingAvg,
        ratingCount: worker.ratingCount,
        serviceIds: worker.serviceIds,
      });
    }
    return { id };
  },
});

export const upsertWorkerLocation = mutation({
  args: {
    internalSecret: v.string(),
    location: workerLocationValidator,
  },
  handler: async (ctx, { internalSecret, location }) => {
    assertInternal(internalSecret);
    const existing = await ctx.db
      .query('workerLocations')
      .withIndex('by_worker_id', (q) => q.eq('workerId', location.workerId))
      .first();
    if (existing) {
      await ctx.db.replace(existing._id, location);
      return { id: existing._id };
    }
    const id = await ctx.db.insert('workerLocations', location);
    return { id };
  },
});

/** Update just the live position (manual locations keep their pinned point). */
export const patchWorkerLocation = mutation({
  args: {
    internalSecret: v.string(),
    workerId: v.string(),
    lat: v.optional(v.number()),
    lng: v.optional(v.number()),
    isOnline: v.optional(v.boolean()),
    source: v.optional(v.string()),
    label: v.optional(v.string()),
    placeId: v.optional(v.string()),
    placeKind: v.optional(v.string()),
    area: v.optional(v.string()),
    currentJobId: v.optional(v.string()),
    updatedAt: v.number(),
  },
  handler: async (ctx, args) => {
    assertInternal(args.internalSecret);
    const existing = await ctx.db
      .query('workerLocations')
      .withIndex('by_worker_id', (q) => q.eq('workerId', args.workerId))
      .first();
    if (!existing) return { updated: false };
    const patch: Record<string, unknown> = { updatedAt: args.updatedAt };
    if (args.isOnline !== undefined) patch.isOnline = args.isOnline;
    if (args.source !== undefined) patch.source = args.source;
    if (args.label !== undefined) patch.label = args.label;
    if (args.placeId !== undefined) patch.placeId = args.placeId;
    if (args.placeKind !== undefined) patch.placeKind = args.placeKind;
    if (args.area !== undefined) patch.area = args.area;
    if (args.currentJobId !== undefined) patch.currentJobId = args.currentJobId;
    if (args.lat !== undefined && args.lng !== undefined) {
      patch.lat = args.lat;
      patch.lng = args.lng;
      patch.latBucket = Math.floor(args.lat * 10);
    }
    await ctx.db.patch(existing._id, patch);
    return { updated: true };
  },
});

export const upsertRequest = mutation({
  args: {
    internalSecret: v.string(),
    request: requestValidator,
  },
  handler: async (ctx, { internalSecret, request }) => {
    assertInternal(internalSecret);
    const id = await upsertByLegacyId(
      ctx,
      'requests',
      request.legacyId,
      request,
    );
    return { id };
  },
});

export const upsertOffers = mutation({
  args: {
    internalSecret: v.string(),
    offers: v.array(offerValidator),
  },
  handler: async (ctx, { internalSecret, offers }) => {
    assertInternal(internalSecret);
    const ids: string[] = [];
    for (const offer of offers) {
      ids.push(
        await upsertByLegacyId(
          ctx,
          'requestOffers',
          offer.legacyId,
          offer,
        ),
      );
    }
    return { count: ids.length, ids };
  },
});

export const upsertJob = mutation({
  args: {
    internalSecret: v.string(),
    job: jobValidator,
  },
  handler: async (ctx, { internalSecret, job }) => {
    assertInternal(internalSecret);
    const id = await upsertByLegacyId(ctx, 'jobs', job.legacyId, job);

    // Keep live presence's currentJobId warm for dispatcher ops.
    const worker = await ctx.db
      .query('workers')
      .withIndex('by_legacy_id', (q) => q.eq('legacyId', job.workerId))
      .first();
    if (worker) {
      const location = await ctx.db
        .query('workerLocations')
        .withIndex('by_worker_id', (q) => q.eq('workerId', job.workerId))
        .first();
      if (location && location.currentJobId !== job.legacyId) {
        const active = [
          'quote_pending',
          'quote_submitted',
          'quote_approved',
          'start_pending',
          'in_progress',
          'completion_pending',
        ].includes(job.status);
        await ctx.db.patch(location._id, {
          currentJobId: active ? job.legacyId : undefined,
        });
      }
    }
    return { id };
  },
});

export const appendJobStatusEvent = mutation({
  args: {
    internalSecret: v.string(),
    event: jobStatusEventValidator,
  },
  handler: async (ctx, { internalSecret, event }) => {
    assertInternal(internalSecret);
    const id = await upsertByLegacyId(
      ctx,
      'jobStatusEvents',
      event.legacyId,
      event,
    );
    return { id };
  },
});

export const upsertChatMessage = mutation({
  args: {
    internalSecret: v.string(),
    message: chatMessageValidator,
  },
  handler: async (ctx, { internalSecret, message }) => {
    assertInternal(internalSecret);
    const id = await upsertByLegacyId(
      ctx,
      'chatMessages',
      message.legacyId,
      message,
    );
    return { id };
  },
});

export const upsertNotification = mutation({
  args: {
    internalSecret: v.string(),
    notification: notificationValidator,
  },
  handler: async (ctx, { internalSecret, notification }) => {
    assertInternal(internalSecret);
    const id = await upsertByLegacyId(
      ctx,
      'notifications',
      notification.legacyId,
      notification,
    );
    return { id };
  },
});

export const upsertBroadcast = mutation({
  args: {
    internalSecret: v.string(),
    broadcast: broadcastValidator,
  },
  handler: async (ctx, { internalSecret, broadcast }) => {
    assertInternal(internalSecret);
    const id = await upsertByLegacyId(
      ctx,
      'broadcasts',
      broadcast.legacyId,
      broadcast,
    );
    return { id };
  },
});

/** Mirror the PostgreSQL read-state change into the live inbox. */
export const markNotificationRead = mutation({
  args: {
    internalSecret: v.string(),
    userId: v.string(),
    legacyId: v.optional(v.string()),
    readAt: v.number(),
  },
  handler: async (ctx, { internalSecret, userId, legacyId, readAt }) => {
    assertInternal(internalSecret);
    if (legacyId) {
      const row = await ctx.db
        .query('notifications')
        .withIndex('by_legacy_id', (q) => q.eq('legacyId', legacyId))
        .first();
      if (!row || row.userId !== userId) return { read: 0 };
      await ctx.db.patch(row._id, { readAt });
      return { read: 1 };
    }
    const rows = await ctx.db
      .query('notifications')
      .withIndex('by_user_read', (q) => q.eq('userId', userId))
      .filter((q) => q.eq(q.field('readAt'), undefined))
      .take(1000);
    for (const row of rows) await ctx.db.patch(row._id, { readAt });
    return { read: rows.length };
  },
});

/** Mirror chat read-state; called after the REST read endpoint commits. */
export const markChatRead = mutation({
  args: {
    internalSecret: v.string(),
    jobLegacyId: v.string(),
    readerId: v.string(),
    readAt: v.number(),
  },
  handler: async (ctx, { internalSecret, jobLegacyId, readerId, readAt }) => {
    assertInternal(internalSecret);
    const rows = await ctx.db
      .query('chatMessages')
      .withIndex('by_job_created', (q) => q.eq('jobLegacyId', jobLegacyId))
      .filter((q) =>
        q.and(
          q.neq(q.field('senderId'), readerId),
          q.eq(q.field('readAt'), undefined),
        ),
      )
      .take(500);
    for (const row of rows) await ctx.db.patch(row._id, { readAt });
    return { read: rows.length };
  },
});
