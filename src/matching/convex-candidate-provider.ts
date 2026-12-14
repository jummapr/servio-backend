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
 * locations in PostgreSQL. If Convex is disabled, returns `null`, or errors,
 * this delegates to the haversine provider: matching must keep working during a
 * live-layer outage, because accepting/booking is still authoritative in PG.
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
        return rows.map((row) => ({
          workerId: row.workerId,
          workerUserId: row.workerUserId,
          ratingAvg: row.ratingAvg,
          distanceM: row.distanceM,
        }));
      }
      this.logger.warn(
        'Convex matching unavailable — using the PostgreSQL candidate query',
      );
    }
    return this.fallback.findCandidates(input);
  }
}
