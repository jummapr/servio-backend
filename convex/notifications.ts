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
 *
 * `audience` scopes the feed to one app's types. A single account can act as
 * both customer and worker, so an unscoped feed would deliver customer-side
 * rows (e.g. `wallet_topup`) to the worker app's live bridge. The type sets
 * mirror `NotificationsService` in the Nest API — keep them in step.
 */
const CUSTOMER_ONLY_TYPES = new Set([
  'wallet_topup',
  'wallet_refund',
  'wallet_refund_failed',
  'booking_fee_paid',
  'booking_fee_credited',
  'booking_fee_released',
  'booking_fee_forfeited',
  'booking_excess_refund',
  'payment_success',
  'quote_submitted',
  'worker_accepted',
  'job_started',
  'job_completion_otp',
]);

const WORKER_ONLY_TYPES = new Set([
  'request_new',
  'request_accepted',
  'payment_received',
  'commission_dues',
  'dues_cleared',
  'payout_requested',
  'payout_approved',
  'payout_processed',
  'quote_rejected',
]);

const audienceArg = v.optional(
  v.union(v.literal('worker'), v.literal('customer')),
);

function visibleTypes(
  type: string,
  audience: 'worker' | 'customer' | undefined,
): boolean {
  if (audience === 'worker') return !CUSTOMER_ONLY_TYPES.has(type);
  if (audience === 'customer') return !WORKER_ONLY_TYPES.has(type);
  return true;
}

export const list = query({
  args: { limit: v.optional(v.number()), audience: audienceArg },
  handler: async (ctx, { limit, audience }) => {
    const userId = await requireUserId(ctx);
    const take = Math.min(Math.max(limit ?? 50, 1), 100);
    // Filtering happens after the take, so over-fetch when scoped or the
    // other side's newest rows would shrink the visible page.
    const rows = await ctx.db
      .query('notifications')
      .withIndex('by_user_created', (q) => q.eq('userId', userId))
      .order('desc')
      .take(audience ? 100 : take);
    return rows
      .filter((row) => visibleTypes(row.type, audience))
      .slice(0, take)
      .map(notificationWire);
  },
});

export const unreadCount = query({
  args: { audience: audienceArg },
  handler: async (ctx, { audience }) => {
    const userId = await requireUserId(ctx);
    const rows = await ctx.db
      .query('notifications')
      .withIndex('by_user_read', (q) =>
        q.eq('userId', userId).eq('readAt', undefined),
      )
      .take(1001);
    return {
      unread: rows.filter((row) => visibleTypes(row.type, audience)).length,
    };
  },
});
