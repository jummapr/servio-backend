import 'reflect-metadata';

/**
 * A candidate worker the matching engine can offer a request to
 * (docs/04 §4 — rating-weighted, distance-sorted).
 */
export interface Candidate {
  workerId: string;
  workerUserId: string;
  ratingAvg: number;
  /** Great-circle distance from the request in meters. */
  distanceM: number;
}

/**
 * R07 — the matching-core interface.
 *
 * Implementations: PostGIS `ST_DWithin`/`ST_Distance` on `worker_location.geom`
 * when the provider has the extension (docs/04 §4), or the haversine provider
 * included here for plain PostgreSQL. The interface exists so the sweeper and
 * accept path never care which one is active.
 */
export interface CandidateProvider {
  findCandidates(input: {
    serviceId: string;
    lat: number;
    lng: number;
    radiusKm: number;
    /** Workers already offered this request must be excluded. */
    requestId: string;
    /** Max candidates to return (fan-out cap). */
    limit: number;
  }): Promise<Candidate[]>;
}

/** DI token for the active CandidateProvider binding. */
export const CANDIDATE_PROVIDER = Symbol.for('SERVIO_CANDIDATE_PROVIDER');
