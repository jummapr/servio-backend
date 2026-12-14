import { v } from 'convex/values';
import { query } from './_generated/server';
import { requireUserId } from './lib/auth';
import { iso, jobWire, timelineWire } from './lib/serialize';

const roleValidator = v.union(v.literal('worker'), v.literal('customer'));

/**
 * J06 — the job list for either party.
 *
 * Only the projection needed by list screens lives here; the REST detail
 * endpoint remains the source for money/OTP/evidence enrichment. This query is
 * what makes status changes appear live: every committed transition syncs the
 * job row, so the list re-renders without polling.
 */
export const list = query({
  args: { role: roleValidator, status: v.optional(v.string()) },
  handler: async (ctx, { role, status }) => {
    const userId = await requireUserId(ctx);
    const byWorker = role === 'worker';

    if (status) {
      const rows = await ctx.db
        .query('jobs')
        .withIndex(
          byWorker ? 'by_worker_user_status' : 'by_customer_status',
          (q) =>
            byWorker
              ? q.eq('workerUserId', userId).eq('status', status)
              : q.eq('customerId', userId).eq('status', status),
        )
        .order('desc')
        .take(100);
      return rows.map(jobWire);
    }

    const rows = await ctx.db
      .query('jobs')
      .withIndex(
        byWorker ? 'by_worker_user_created' : 'by_customer_created',
        (q) =>
          byWorker ? q.eq('workerUserId', userId) : q.eq('customerId', userId),
      )
      .order('desc')
      .take(100);
    return rows.map(jobWire);
  },
});

/**
 * J06 — a single job + its immutable timeline.
 *
 * `viewerRole` tells the UI which actions to render. The lookup is scoped to
 * the caller: a non-participant gets `null`, never another customer's job.
 */
export const get = query({
  args: { jobId: v.string() },
  handler: async (ctx, { jobId }) => {
    const userId = await requireUserId(ctx);
    const job = await ctx.db
      .query('jobs')
      .withIndex('by_legacy_id', (q) => q.eq('legacyId', jobId))
      .first();
    if (!job) return null;

    const viewerRole =
      job.customerId === userId
        ? ('customer' as const)
        : job.workerUserId === userId
          ? ('worker' as const)
          : null;
    if (!viewerRole) return null;

    const timeline = await ctx.db
      .query('jobStatusEvents')
      .withIndex('by_job_created', (q) => q.eq('jobLegacyId', jobId))
      .order('asc')
      .collect();

    return {
      ...jobWire(job),
      viewerRole,
      timeline: timeline.map(timelineWire),
    };
  },
});

/**
 * Lightweight status subscriptions used by detail screens to refresh their
 * REST-enriched view only when something actually changed.
 */
export const statusOf = query({
  args: { jobId: v.string() },
  handler: async (ctx, { jobId }) => {
    const userId = await requireUserId(ctx);
    const job = await ctx.db
      .query('jobs')
      .withIndex('by_legacy_id', (q) => q.eq('legacyId', jobId))
      .first();
    if (!job) return null;
    if (job.customerId !== userId && job.workerUserId !== userId) return null;
    return { status: job.status, updatedAt: iso(job.updatedAt) };
  },
});

/**
 * The job created from a request (customer matching → job handoff).
 *
 * The matching screen subscribes to this so it can replace itself the moment
 * the accept path commits the job, instead of polling.
 */
export const byRequest = query({
  args: { requestId: v.string() },
  handler: async (ctx, { requestId }) => {
    const userId = await requireUserId(ctx);
    const request = await ctx.db
      .query('requests')
      .withIndex('by_legacy_id', (q) => q.eq('legacyId', requestId))
      .first();
    if (!request || request.customerId !== userId) return null;
    const job = await ctx.db
      .query('jobs')
      .withIndex('by_request', (q) => q.eq('requestLegacyId', requestId))
      .first();
    return job ? { id: job.legacyId, status: job.status } : null;
  },
});

/**
 * The assigned worker's live position for a job.
 *
 * The old socket streamed `job:location` only while a worker was on site. The
 * Convex equivalent reads the mirrored presence row, gated by the job status
 * and the 90s freshness rule so a customer never sees a stale or unrelated
 * position. Returns `null` before the customer approves the quote (nobody is
 * travelling yet) and after the job ends.
 */
const TRACKABLE_JOB_STATUSES = new Set<string>([
  'quote_approved',
  'start_pending',
  'in_progress',
  'completion_pending',
]);

export const workerLocation = query({
  args: { jobId: v.string() },
  handler: async (ctx, { jobId }) => {
    const userId = await requireUserId(ctx);
    const job = await ctx.db
      .query('jobs')
      .withIndex('by_legacy_id', (q) => q.eq('legacyId', jobId))
      .first();
    if (!job) return null;
    if (job.customerId !== userId && job.workerUserId !== userId) return null;
    if (!TRACKABLE_JOB_STATUSES.has(job.status)) return null;

    const location = await ctx.db
      .query('workerLocations')
      .withIndex('by_worker_id', (q) => q.eq('workerId', job.workerId))
      .first();
    if (!location || !location.isOnline) return null;
    if (Date.now() - location.updatedAt > 90_000) return null;
    if (location.currentJobId && location.currentJobId !== jobId) return null;
    return {
      lat: location.lat,
      lng: location.lng,
      updatedAt: iso(location.updatedAt),
    };
  },
});
