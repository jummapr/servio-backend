import { v } from 'convex/values';
import { query } from './_generated/server';
import { assertInternal } from './lib/auth';
import { haversineMeters, latBucketOf, rankCandidates } from './lib/geo';

/** "Online but stale (>90s) → treated offline" (docs/01 §4.2). */
export const PRESENCE_STALE_MS = 90_000;

/**
 * R07 — candidate discovery from the live Convex projection.
 *
 * The API calls this before inserting the authoritative PostgreSQL offer rows.
 * It reads only the `workerLocations` table (which denormalizes the worker's
 * KYC status, work status, rating and active service ids), so one indexed
 * range plus an in-memory haversine check answers the query.
 *
 * `latBucket` is the 0.1° (~11 km) bucket written by the sync listener. At the
 * 5–10 km matching radii at most three buckets are scanned. Ranking follows
 * docs/04 §4: `distance + (5 - rating) * 200`.
 */
export const candidates = query({
  args: {
    internalSecret: v.string(),
    serviceId: v.string(),
    lat: v.number(),
    lng: v.number(),
    radiusKm: v.number(),
    /** Exclude workers already offered this request (offer retries). */
    requestId: v.optional(v.string()),
    excludeWorkerIds: v.optional(v.array(v.string())),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    assertInternal(args.internalSecret);

    const radiusM = Math.min(Math.max(args.radiusKm, 0.1), 50) * 1000;
    const limit = Math.min(Math.max(args.limit ?? 10, 1), 50);
    const excluded = new Set(args.excludeWorkerIds ?? []);
    const requestId = args.requestId;
    if (requestId) {
      const alreadyOffered = await ctx.db
        .query('requestOffers')
        .withIndex('by_request', (q) => q.eq('requestLegacyId', requestId))
        .take(50);
      for (const offer of alreadyOffered) excluded.add(offer.workerId);
    }
    const now = Date.now();

    // Bucket range covering the radius, widened by one bucket so a candidate
    // just across a bucket boundary is never missed.
    const latDelta = args.radiusKm / 111 + 0.02;
    const minBucket = latBucketOf(args.lat - latDelta) - 1;
    const maxBucket = latBucketOf(args.lat + latDelta) + 1;

    const buckets: number[] = [];
    for (let bucket = minBucket; bucket <= maxBucket; bucket++) {
      buckets.push(bucket);
    }

    const rows = (
      await Promise.all(
        buckets.map((bucket) =>
          ctx.db
            .query('workerLocations')
            .withIndex('by_online_lat', (q) =>
              q.eq('isOnline', true).eq('latBucket', bucket),
            )
            .take(250),
        ),
      )
    ).flat();

    const candidates = [];
    for (const row of rows) {
      if (!row.isOnline) continue;
      if (now - row.updatedAt > PRESENCE_STALE_MS) continue;
      if (row.kycStatus !== 'approved') continue;
      if (row.workerStatus !== 'active') continue;
      if (!row.serviceIds.includes(args.serviceId)) continue;
      if (excluded.has(row.workerId)) continue;
      const distanceM = haversineMeters(args.lat, args.lng, row.lat, row.lng);
      if (distanceM > radiusM) continue;
      candidates.push({
        workerId: row.workerId,
        workerUserId: row.workerUserId,
        fullName: row.fullName,
        ratingAvg: row.ratingAvg,
        ratingCount: row.ratingCount,
        distanceM,
        lat: row.lat,
        lng: row.lng,
      });
    }

    return rankCandidates(candidates, limit);
  },
});
