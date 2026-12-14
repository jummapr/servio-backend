import { v } from 'convex/values';
import { query } from './_generated/server';
import { requireUserId } from './lib/auth';
import { offerWire } from './lib/serialize';

/**
 * R08/R09 — the worker's live offer inbox.
 *
 * A new `request_offers` row is synced the moment the API commits it, so the
 * worker's home screen receives the offer without polling. The offer embeds
 * the request + address context, which keeps this a single indexed read.
 */
export const pendingForMe = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const now = Date.now();
    const rows = await ctx.db
      .query('requestOffers')
      .withIndex('by_worker_user_sent', (q) => q.eq('workerUserId', userId))
      .order('desc')
      .filter((q) =>
        q.and(
          q.eq(q.field('status'), 'sent'),
          q.gt(q.field('expiresAt'), now),
        ),
      )
      .take(50);
    return rows.map(offerWire);
  },
});

/**
 * The offers a customer's active request was broadcast to. Used by the
 * tracking screen to show "N pros notified" live.
 */
export const forRequest = query({
  args: { requestId: v.string() },
  handler: async (ctx, { requestId }) => {
    const userId = await requireUserId(ctx);
    const request = await ctx.db
      .query('requests')
      .withIndex('by_legacy_id', (q) => q.eq('legacyId', requestId))
      .first();
    if (!request || request.customerId !== userId) return [];
    const rows = await ctx.db
      .query('requestOffers')
      .withIndex('by_request', (q) => q.eq('requestLegacyId', requestId))
      .collect();
    return rows.map(offerWire);
  },
});
