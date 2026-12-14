import { v } from 'convex/values';
import { query } from './_generated/server';
import { requireUserId } from './lib/auth';
import { notificationWire } from './lib/serialize';

/**
 * RT02 — the live notification inbox.
 *
 * Read state is owned by the API (`PATCH /api/v1/notifications/read[/:id]`)
 * and mirrored by the sync listener, so there is deliberately no client
 * `markRead` mutation here: one writer keeps PostgreSQL and Convex in step.
 */
export const list = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, { limit }) => {
    const userId = await requireUserId(ctx);
    const take = Math.min(Math.max(limit ?? 50, 1), 100);
    const rows = await ctx.db
      .query('notifications')
      .withIndex('by_user_created', (q) => q.eq('userId', userId))
      .order('desc')
      .take(take);
    return rows.map(notificationWire);
  },
});

export const unreadCount = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const rows = await ctx.db
      .query('notifications')
      .withIndex('by_user_read', (q) =>
        q.eq('userId', userId).eq('readAt', undefined),
      )
      .take(1001);
    return { unread: rows.length };
  },
});
