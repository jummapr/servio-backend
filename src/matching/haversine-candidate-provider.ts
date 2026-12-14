import 'reflect-metadata';
import { Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { DrizzleService } from '../db/drizzle.service';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import {
  requestOffers,
  workerLocations,
  workerSkills,
  workers,
} from '../db/index';
import type {
  Candidate,
  CandidateProvider,
} from './candidate-provider.interface';
import { haversineMeters, rankCandidates } from './geo';

type Db = NodePgDatabase<typeof schema>;

/** "Online but stale (>90s) → treated offline" (docs/01 §4.2). */
export const PRESENCE_STALE_MS = 90_000;

/**
 * R07 — haversine candidate provider for PostgreSQL without PostGIS.
 *
 * SQL filters the cheap facts first (worker active + KYC approved + skill
 * match), then the online set is checked against the stale rule in JS, every
 * qualifying worker's distance is computed with haversine, and the
 * rating-weighted rank (`docs/04 §4`) picks the `limit` nearest.
 */
@Injectable()
export class HaversineCandidateProvider implements CandidateProvider {
  constructor(private readonly drizzle: DrizzleService) {}

  private db(): Db {
    return this.drizzle.get();
  }

  async findCandidates(input: {
    serviceId: string;
    lat: number;
    lng: number;
    radiusKm: number;
    requestId: string;
    limit: number;
  }): Promise<Candidate[]> {
    const [skillRows, workerRows, onlineRows, alreadyOfferedIds] =
      await Promise.all([
        this.db()
          .select({ workerId: workerSkills.workerId })
          .from(workerSkills)
          .where(
            and(
              eq(workerSkills.serviceId, input.serviceId),
              eq(workerSkills.isActive, true),
            ),
          ),
        this.db()
          .select({
            id: workers.id,
            userId: workers.userId,
            ratingAvg: workers.ratingAvg,
          })
          .from(workers)
          .where(
            and(
              eq(workers.status, 'active'),
              eq(workers.kycStatus, 'approved'),
            ),
          ),
        this.db()
          .select({
            workerId: workerLocations.workerId,
            lat: workerLocations.lat,
            lng: workerLocations.lng,
            updatedAt: workerLocations.updatedAt,
          })
          .from(workerLocations)
          .where(eq(workerLocations.isOnline, true)),
        this.db()
          .select({ workerId: requestOffers.workerId })
          .from(requestOffers)
          .where(eq(requestOffers.requestId, input.requestId)),
      ]);

    const offeringService = new Set(skillRows.map((r) => r.workerId));
    const activeById = new Map(workerRows.map((w) => [w.id, w]));
    const alreadyOffered = new Set(alreadyOfferedIds.map((r) => r.workerId));

    const radiusM = input.radiusKm * 1000;
    const now = Date.now();

    const candidates: Candidate[] = [];
    for (const loc of onlineRows) {
      const worker = activeById.get(loc.workerId);
      if (!worker || !offeringService.has(loc.workerId)) continue;
      if (alreadyOffered.has(loc.workerId)) continue;
      if (now - loc.updatedAt.getTime() > PRESENCE_STALE_MS) continue;
      const distanceM = haversineMeters(input.lat, input.lng, loc.lat, loc.lng);
      if (distanceM > radiusM) continue;
      candidates.push({
        workerId: worker.id,
        workerUserId: worker.userId,
        ratingAvg: worker.ratingAvg,
        distanceM,
      });
    }

    return rankCandidates(candidates, input.limit);
  }
}
