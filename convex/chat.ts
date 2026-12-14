import { v } from 'convex/values';
import { query } from './_generated/server';
import { requireUserId } from './lib/auth';
import { chatWire } from './lib/serialize';

/**
 * RT06 — the live chat thread for a job.
 *
 * Messages are written by the API (`POST /api/v1/jobs/:id/chat`) and mirrored
 * here; the query is reactive, so both parties see each message immediately.
 */
export const list = query({
  args: { jobId: v.string(), limit: v.optional(v.number()) },
  handler: async (ctx, { jobId, limit }) => {
    const userId = await requireUserId(ctx);
    const job = await ctx.db
      .query('jobs')
      .withIndex('by_legacy_id', (q) => q.eq('legacyId', jobId))
      .first();
    if (!job) return [];
    if (job.customerId !== userId && job.workerUserId !== userId) return [];

    const take = Math.min(Math.max(limit ?? 100, 1), 500);
    const rows = await ctx.db
      .query('chatMessages')
      .withIndex('by_job_created', (q) => q.eq('jobLegacyId', jobId))
      .order('asc')
      .take(take);
    return rows.map(chatWire);
  },
});

/** Unread messages in a thread (messages from the other party). */
export const unreadCount = query({
  args: { jobId: v.string() },
  handler: async (ctx, { jobId }) => {
    const userId = await requireUserId(ctx);
    const job = await ctx.db
      .query('jobs')
      .withIndex('by_legacy_id', (q) => q.eq('legacyId', jobId))
      .first();
    if (!job) return { unread: 0 };
    if (job.customerId !== userId && job.workerUserId !== userId) {
      return { unread: 0 };
    }
    const rows = await ctx.db
      .query('chatMessages')
      .withIndex('by_job_created', (q) => q.eq('jobLegacyId', jobId))
      .filter((q) =>
        q.and(
          q.neq(q.field('senderId'), userId),
          q.eq(q.field('readAt'), undefined),
        ),
      )
      .take(500);
    return { unread: rows.length };
  },
});
