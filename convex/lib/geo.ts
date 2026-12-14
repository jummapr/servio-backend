/** Great-circle distance in meters (haversine). */
export function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** 0.1° (~11 km) latitude bucket used by the matching index. */
export function latBucketOf(lat: number): number {
  return Math.floor(lat * 10);
}

export interface RankedCandidate {
  workerId: string;
  workerUserId: string;
  fullName?: string;
  ratingAvg: number;
  ratingCount: number;
  distanceM: number;
  lat: number;
  lng: number;
}

/** docs/04 §4: distance + (5 - rating) * 200, closest first. */
export function rankCandidates(
  candidates: RankedCandidate[],
  limit: number,
): RankedCandidate[] {
  return candidates
    .map((candidate) => ({
      candidate,
      score:
        candidate.distanceM +
        (5 - Math.min(Math.max(candidate.ratingAvg, 0), 5)) * 200,
    }))
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map((entry) => entry.candidate);
}
