import { internalMutation } from './_generated/server';

/** Must match `PRESENCE_STALE_MS` in matching.ts and the API's sweeper. */
const PRESENCE_STALE_MS = 90_000;

/**
 * Safety net for the live presence index.
 *
 * PostgreSQL's sweeper is the primary writer, but this runs inside Convex too
 * so a missed sync can never leave a ghost worker matchable forever.
 */
export const expireStalePresence = internalMutation({
  args: {},
  handler: async (ctx) => {
    const cutoff = Date.now() - PRESENCE_STALE_MS;
    const rows = await ctx.db
      .query('workerLocations')
      .withIndex('by_online_updated', (q) =>
        q.eq('isOnline', true).lt('updatedAt', cutoff),
      )
      .take(500);
    for (const row of rows) {
      await ctx.db.patch(row._id, { isOnline: false });
    }
    return { offline: rows.length };
  },
});

/** Keep the presence table bounded (90 days of last-seen history). */
export const prunePresence = internalMutation({
  args: {},
  handler: async (ctx) => {
    const cutoff = Date.now() - 90 * 24 * 60 * 60_000;
    const rows = await ctx.db
      .query('presence')
      .withIndex('by_last_seen', (q) => q.lt('lastSeenAt', cutoff))
      .take(1000);
    for (const row of rows) await ctx.db.delete(row._id);
    return { deleted: rows.length };
  },
});
