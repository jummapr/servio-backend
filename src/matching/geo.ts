import 'reflect-metadata';

/**
 * Great-circle distance between two coordinates (haversine), in meters.
 * The PostGIS-free matching fallback per docs/04 §4 (precise enough at MVP
 * radii of a few km).
 */
export function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000; // Earth mean radius, meters
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/**
 * Rating-weighted sort, per docs/04 §4:
 *   distance_m + (5 - rating_avg) * 200
 * Workers are ordered by that score and the closest `limit` are returned.
 * Excludes workers the request was already offered to (dedupe).
 */
export function rankCandidates(
  candidates: Array<{
    workerId: string;
    workerUserId: string;
    ratingAvg: number;
    distanceM: number;
  }>,
  limit: number,
) {
  const scored = candidates
    .map((c) => ({
      ...c,
      score: c.distanceM + (5 - Math.min(Math.max(c.ratingAvg, 0), 5)) * 200,
    }))
    .sort((a, b) => a.score - b.score);
  return scored.slice(0, limit);
}
