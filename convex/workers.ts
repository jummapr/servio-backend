import { query } from './_generated/server';
import { requireUserId } from './lib/auth';
import { workerLocationWire, workerWire } from './lib/serialize';

/**
 * Worker-facing live queries.
 *
 * The worker document is the PostgreSQL projection maintained by the sync
 * listener; `location` is the live presence row. Both are reactive, so any
 * dashboard bound to `workers.me` updates as soon as the API commits a change.
 */
export const me = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const worker = await ctx.db
      .query('workers')
      .withIndex('by_user_id', (q) => q.eq('userId', userId))
      .first();
    if (!worker) return null;

    const location = await ctx.db
      .query('workerLocations')
      .withIndex('by_worker_id', (q) => q.eq('workerId', worker.legacyId))
      .first();

    return {
      ...workerWire(worker),
      location: location ? workerLocationWire(location) : null,
    };
  },
});
