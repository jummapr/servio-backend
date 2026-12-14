import { v } from 'convex/values';
import { mutation } from './_generated/server';
import { requireUserId } from './lib/auth';

/**
 * App presence for any signed-in user.
 *
 * Worker presence/location remains owned by PostgreSQL (it gates matching and
 * the REST dashboard) and is mirrored here by the sync listener. This table is
 * the lightweight "last seen" signal for customers, used by support/ops views
 * and future live dispatch tooling.
 *
 * Clients call `heartbeat` every 30 seconds while the app is foregrounded and
 * `offline` when they sign out.
 */
export const heartbeat = mutation({
  args: {
    platform: v.optional(v.string()),
    appVersion: v.optional(v.string()),
    currentJobId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const now = Date.now();
    const existing = await ctx.db
      .query('presence')
      .withIndex('by_user_id', (q) => q.eq('userId', userId))
      .first();

    if (existing) {
      await ctx.db.patch(existing._id, {
        lastSeenAt: now,
        ...(args.platform !== undefined ? { platform: args.platform } : {}),
        ...(args.appVersion !== undefined
          ? { appVersion: args.appVersion }
          : {}),
        ...(args.currentJobId !== undefined
          ? { currentJobId: args.currentJobId }
          : {}),
      });
      return { lastSeenAt: now };
    }

    await ctx.db.insert('presence', {
      userId,
      role: 'user',
      lastSeenAt: now,
      platform: args.platform,
      appVersion: args.appVersion,
      currentJobId: args.currentJobId,
    });
    return { lastSeenAt: now };
  },
});

/** Explicit sign-out signal; the row is kept for audit/history. */
export const offline = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const existing = await ctx.db
      .query('presence')
      .withIndex('by_user_id', (q) => q.eq('userId', userId))
      .first();
    if (!existing) return { updated: false };
    await ctx.db.patch(existing._id, { lastSeenAt: 0, currentJobId: undefined });
    return { updated: true };
  },
});
