import { v } from 'convex/values';
import { query } from './_generated/server';
import { requireUserId } from './lib/auth';
import { requestWire } from './lib/serialize';

/**
 * R03/R04 — customer request projection.
 *
 * The matching screen subscribes to `requests.myActive`, so a request becomes
 * `accepted` (or a worker is replaced after a rejected quote) at the same
 * moment the API commits the transition.
 */
export const myActive = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const rows = await ctx.db
      .query('requests')
      .withIndex('by_customer_created', (q) => q.eq('customerId', userId))
      .order('desc')
      .filter((q) =>
        q.or(
          q.eq(q.field('status'), 'searching'),
          q.eq(q.field('status'), 'accepted'),
        ),
      )
      .take(20);
    return rows.map(requestWire);
  },
});

export const get = query({
  args: { requestId: v.string() },
  handler: async (ctx, { requestId }) => {
    const userId = await requireUserId(ctx);
    const row = await ctx.db
      .query('requests')
      .withIndex('by_legacy_id', (q) => q.eq('legacyId', requestId))
      .first();
    if (!row || row.customerId !== userId) return null;
    return requestWire(row);
  },
});
