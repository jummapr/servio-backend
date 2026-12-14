import 'reflect-metadata';
import { Inject, Injectable } from '@nestjs/common';
import { CONFIG, LOGGER } from '../config/config.module';
import type { AppConfig } from '../config/config';
import type { Logger } from 'pino';
import { ConvexService } from '../convex/convex.service';
import type {
  Candidate,
  CandidateProvider,
} from './candidate-provider.interface';
import { HaversineCandidateProvider } from './haversine-candidate-provider';
import { rankCandidates } from './geo';

interface ConvexCandidate {
  workerId: string;
  workerUserId: string;
  ratingAvg: number;
  distanceM: number;
}

/**
 * R07 — live candidate discovery from Convex, PostgreSQL as the fallback.
 *
 * The Convex `workerLocations` projection is updated the moment presence is
 * committed, so the matching sweep does not need to join skills/workers/
 * locations in PostgreSQL. The projection is a cache, though — it can lag a
 * just-changed skill or presence row — so its candidates are always unioned
 * with the PostgreSQL query (which is authoritative for accepting/booking).
 * If Convex is disabled, returns `null`, or errors, the PostgreSQL result is
 * used on its own: matching must keep working during a live-layer outage.
 */
@Injectable()
export class ConvexCandidateProvider implements CandidateProvider {
  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly convex: ConvexService,
    private readonly fallback: HaversineCandidateProvider,
  ) {}

  async findCandidates(input: {
    serviceId: string;
    lat: number;
    lng: number;
    radiusKm: number;
    requestId: string;
    limit: number;
  }): Promise<Candidate[]> {
    if (this.convex.enabled) {
      const rows = await this.convex.read<ConvexCandidate[]>(
        'matching:candidates',
        {
          internalSecret: this.config.convex.internalSecret,
          serviceId: input.serviceId,
          lat: input.lat,
          lng: input.lng,
          radiusKm: input.radiusKm,
          requestId: input.requestId,
          limit: input.limit,
        },
      );
      if (rows) {
        // Union with PostgreSQL instead of trusting the projection alone.
        // The Convex mirror can lag reality (a skill just turned on, a
        // presence row not yet synced, a backfill gap): an empty answer
        // here used to mean "no worker exists" even while a matching
        // worker was online in PostgreSQL, and the request silently
        // expired with nobody notified. PostgreSQL is the source of
        // truth, so always merge it in and de-duplicate by worker.
        const merged = new Map(
          rows.map((row) => [
            row.workerId,
            {
              workerId: row.workerId,
              workerUserId: row.workerUserId,
              ratingAvg: row.ratingAvg,
              distanceM: row.distanceM,
            },
          ]),
        );
        const fromPostgres = await this.fallback.findCandidates(input);
        for (const candidate of fromPostgres) {
          if (!merged.has(candidate.workerId)) {
            merged.set(candidate.workerId, candidate);
          }
        }
        return rankCandidates([...merged.values()], input.limit);
      }
      this.logger.warn(
        'Convex matching unavailable — using the PostgreSQL candidate query',
      );
    }
    return this.fallback.findCandidates(input);
  }
}
