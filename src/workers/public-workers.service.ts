import 'reflect-metadata';
import { Injectable } from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import {
  jobEvidence,
  jobs,
  ratings,
  services,
  user,
  workerLocations,
  workerSkills,
  workers,
} from '../db/index';
import { NotFoundError } from '../common/errors';
import { DrizzleService } from '../db/drizzle.service';
import { haversineMeters } from '../matching/geo';
import { PRESENCE_STALE_MS } from '../matching/haversine-candidate-provider';
import { searchTokens, tokenRegex } from '../common/search-text';

type Db = NodePgDatabase<typeof schema>;

const DEFAULT_RADIUS_KM = 25;
const MAX_RADIUS_KM = 50;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
/** Workers inspected before the radius filter when coordinates are supplied. */
const CANDIDATE_POOL = 200;
/** Workers inspected for a text search before the distance filter. */
const SEARCH_CANDIDATE_POOL = 500;
const REVIEW_LIMIT = 10;
const RECENT_WORK_LIMIT = 9;

/** One service (trade) a pro offers. */
export interface PublicWorkerService {
  id: string;
  name: string;
  slug: string;
  yearsExperience: number;
}

/** A directory card — no private location, KYC document or wallet data. */
export interface PublicWorker {
  id: string;
  fullName: string | null;
  city: string | null;
  avatarUrl: string | null;
  ratingAvg: number;
  ratingCount: number;
  jobsCompleted: number;
  joinedAt: string;
  isOnline: boolean;
  /** Straight-line distance from the supplied point, or `null` without one. */
  distanceM: number | null;
  /** Longest trade experience on the worker's active skills. */
  yearsExperience: number;
  services: PublicWorkerService[];
}

/** A public rating left by a customer. */
export interface PublicWorkerReview {
  id: string;
  stars: number;
  tags: string[];
  comment: string | null;
  createdAt: string;
  authorName: string;
}

/** A photo the pro added to a completed job. The key is an ImageKit filePath. */
export interface PublicWorkerWork {
  id: string;
  key: string;
  createdAt: string;
}

export interface PublicWorkerProfile extends PublicWorker {
  reviews: PublicWorkerReview[];
  recentWork: PublicWorkerWork[];
}

export interface ListPublicWorkersInput {
  serviceId?: string;
  lat?: number;
  lng?: number;
  radiusKm?: number;
  limit?: number;
}

export interface SearchPublicWorkersInput {
  query: string;
  /** Service ids matched by the search — workers offering any are included. */
  serviceIds: string[];
  page?: number;
  limit?: number;
  lat?: number;
  lng?: number;
  radiusKm?: number;
}

export interface SearchPublicWorkersResult {
  data: PublicWorker[];
  total: number;
}

/** The columns every worker card needs, before skills and presence are joined. */
interface WorkerCardRow {
  id: string;
  fullName: string | null;
  city: string | null;
  ratingAvg: number;
  ratingCount: number;
  jobsCompleted: number;
  createdAt: Date;
  avatarUrl: string | null;
}

/**
 * The public pro directory (workers only, never customers).
 *
 * Visibility is the same rule matching uses: `status = active` and
 * `kycStatus = approved`. Only public profile data is returned — name, city,
 * avatar, rating, completed jobs, active trades and (optionally) distance. The
 * stored presence coordinates, KYC documents and bank details never leave the
 * server; a distance is computed and the point itself is discarded.
 */
@Injectable()
export class PublicWorkersService {
  constructor(private readonly drizzle: DrizzleService) {}

  private db(): Db {
    return this.drizzle.get();
  }

  /** Top-rated verified pros, optionally narrowed to one service and radius. */
  async list(input: ListPublicWorkersInput): Promise<PublicWorker[]> {
    const limit = clamp(input.limit ?? DEFAULT_LIMIT, 1, MAX_LIMIT);
    const radiusKm = clamp(
      input.radiusKm ?? DEFAULT_RADIUS_KM,
      1,
      MAX_RADIUS_KM,
    );
    const hasCoords = input.lat !== undefined && input.lng !== undefined;

    const conditions = [
      eq(workers.status, 'active'),
      eq(workers.kycStatus, 'approved'),
    ];

    if (input.serviceId) {
      const offering = await this.db()
        .select({ workerId: workerSkills.workerId })
        .from(workerSkills)
        .where(
          and(
            eq(workerSkills.serviceId, input.serviceId),
            eq(workerSkills.isActive, true),
          ),
        );
      if (offering.length === 0) return [];
      conditions.push(
        inArray(
          workers.id,
          offering.map((row) => row.workerId),
        ),
      );
    }

    const rows = await this.db()
      .select({
        id: workers.id,
        fullName: workers.fullName,
        city: workers.city,
        ratingAvg: workers.ratingAvg,
        ratingCount: workers.ratingCount,
        jobsCompleted: workers.jobsCompleted,
        createdAt: workers.createdAt,
        avatarUrl: user.avatarUrl,
      })
      .from(workers)
      .innerJoin(user, eq(workers.userId, user.id))
      .where(and(...conditions))
      .orderBy(
        desc(workers.ratingAvg),
        desc(workers.ratingCount),
        desc(workers.jobsCompleted),
        asc(workers.createdAt),
      )
      .limit(hasCoords ? CANDIDATE_POOL : limit);

    if (rows.length === 0) return [];
    const cards = await this.toCards(rows, {
      hasCoords,
      lat: input.lat,
      lng: input.lng,
      radiusKm,
    });
    return cards.slice(0, limit);
  }

  /**
   * Text search over the public directory.
   *
   * A worker matches when their name or city contains every query token, or
   * when they offer a service matched by the same search. Results use the
   * directory's rating-first order and are sliced into the requested page.
   */
  async search(
    input: SearchPublicWorkersInput,
  ): Promise<SearchPublicWorkersResult> {
    const limit = clamp(input.limit ?? DEFAULT_LIMIT, 1, MAX_LIMIT);
    const page = Math.max(1, Math.floor(input.page ?? 1));
    const radiusKm = clamp(
      input.radiusKm ?? DEFAULT_RADIUS_KM,
      1,
      MAX_RADIUS_KM,
    );
    const hasCoords = input.lat !== undefined && input.lng !== undefined;
    const tokens = searchTokens(input.query);
    if (tokens.length === 0) return { data: [], total: 0 };

    const nameConditions = tokens.map((token) => {
      const pattern = tokenRegex(token);
      return or(
        sql`coalesce(${workers.fullName}, '') ~* ${pattern}`,
        sql`coalesce(${workers.city}, '') ~* ${pattern}`,
      ) as SQL;
    });

    const matches: SQL[] = [or(...nameConditions) as SQL];

    if (input.serviceIds.length > 0) {
      const offering = await this.db()
        .select({ workerId: workerSkills.workerId })
        .from(workerSkills)
        .where(
          and(
            inArray(workerSkills.serviceId, input.serviceIds),
            eq(workerSkills.isActive, true),
          ),
        );
      if (offering.length > 0) {
        matches.push(
          inArray(
            workers.id,
            offering.map((row) => row.workerId),
          ),
        );
      }
    }

    const rows = await this.db()
      .select({
        id: workers.id,
        fullName: workers.fullName,
        city: workers.city,
        ratingAvg: workers.ratingAvg,
        ratingCount: workers.ratingCount,
        jobsCompleted: workers.jobsCompleted,
        createdAt: workers.createdAt,
        avatarUrl: user.avatarUrl,
      })
      .from(workers)
      .innerJoin(user, eq(workers.userId, user.id))
      .where(
        and(
          eq(workers.status, 'active'),
          eq(workers.kycStatus, 'approved'),
          or(...matches),
        ),
      )
      .orderBy(
        desc(workers.ratingAvg),
        desc(workers.ratingCount),
        desc(workers.jobsCompleted),
        asc(workers.createdAt),
      )
      .limit(SEARCH_CANDIDATE_POOL);

    if (rows.length === 0) return { data: [], total: 0 };

    const cards = await this.toCards(rows, {
      hasCoords,
      lat: input.lat,
      lng: input.lng,
      radiusKm,
    });
    const start = (page - 1) * limit;
    return {
      data: cards.slice(start, start + limit),
      total: cards.length,
    };
  }

  /** One pro's public profile: trades, reviews and photos from finished jobs. */
  async get(
    id: string,
    input: { lat?: number; lng?: number } = {},
  ): Promise<PublicWorkerProfile> {
    const [row] = await this.db()
      .select({
        id: workers.id,
        userId: workers.userId,
        fullName: workers.fullName,
        city: workers.city,
        ratingAvg: workers.ratingAvg,
        ratingCount: workers.ratingCount,
        jobsCompleted: workers.jobsCompleted,
        createdAt: workers.createdAt,
        avatarUrl: user.avatarUrl,
      })
      .from(workers)
      .innerJoin(user, eq(workers.userId, user.id))
      .where(
        and(
          eq(workers.id, id),
          eq(workers.status, 'active'),
          eq(workers.kycStatus, 'approved'),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundError('Worker not found');

    const [skillRows, locationRow, reviewRows, workRows] = await Promise.all([
      this.skillsFor([row.id]),
      this.db()
        .select({
          lat: workerLocations.lat,
          lng: workerLocations.lng,
          isOnline: workerLocations.isOnline,
          updatedAt: workerLocations.updatedAt,
        })
        .from(workerLocations)
        .where(eq(workerLocations.workerId, row.id))
        .limit(1)
        .then((locations) => locations[0] ?? null),
      this.db()
        .select({
          id: ratings.id,
          stars: ratings.stars,
          tags: ratings.tags,
          comment: ratings.comment,
          createdAt: ratings.createdAt,
          authorName: user.name,
        })
        .from(ratings)
        .innerJoin(user, eq(ratings.customerId, user.id))
        .where(eq(ratings.workerId, row.id))
        .orderBy(desc(ratings.createdAt))
        .limit(REVIEW_LIMIT),
      this.db()
        .select({
          id: jobEvidence.id,
          key: jobEvidence.objectKey,
          createdAt: jobEvidence.createdAt,
        })
        .from(jobEvidence)
        .innerJoin(jobs, eq(jobEvidence.jobId, jobs.id))
        .where(
          and(
            eq(jobs.workerId, row.id),
            eq(jobs.status, 'completed'),
            eq(jobEvidence.kind, 'photo'),
            eq(jobEvidence.uploaderId, row.userId),
            isNotNull(jobEvidence.objectKey),
          ),
        )
        .orderBy(desc(jobEvidence.createdAt))
        .limit(RECENT_WORK_LIMIT),
    ]);

    const workerServices = groupSkills(skillRows).get(row.id) ?? [];
    const hasCoords = input.lat !== undefined && input.lng !== undefined;
    const now = Date.now();

    return {
      id: row.id,
      fullName: row.fullName,
      city: row.city,
      avatarUrl: row.avatarUrl,
      ratingAvg: row.ratingAvg,
      ratingCount: row.ratingCount,
      jobsCompleted: row.jobsCompleted,
      joinedAt: row.createdAt.toISOString(),
      isOnline:
        Boolean(locationRow?.isOnline) &&
        now - (locationRow?.updatedAt.getTime() ?? 0) <= PRESENCE_STALE_MS,
      distanceM:
        hasCoords && locationRow
          ? Math.round(
              haversineMeters(
                input.lat!,
                input.lng!,
                locationRow.lat,
                locationRow.lng,
              ),
            )
          : null,
      yearsExperience: workerServices.reduce(
        (max, service) => Math.max(max, service.yearsExperience),
        0,
      ),
      services: workerServices,
      reviews: reviewRows.map((review) => ({
        id: review.id,
        stars: review.stars,
        tags: review.tags ?? [],
        comment: review.comment,
        createdAt: review.createdAt.toISOString(),
        authorName: publicAuthorName(review.authorName),
      })),
      recentWork: workRows.flatMap((work) =>
        work.key
          ? [
              {
                id: work.id,
                key: work.key,
                createdAt: work.createdAt.toISOString(),
              },
            ]
          : [],
      ),
    };
  }

  /** Join skills + presence, apply the radius filter and sort the cards. */
  private async toCards(
    rows: WorkerCardRow[],
    input: {
      hasCoords: boolean;
      lat?: number;
      lng?: number;
      radiusKm: number;
    },
  ): Promise<PublicWorker[]> {
    const ids = rows.map((row) => row.id);
    const [skillRows, locationRows] = await Promise.all([
      this.skillsFor(ids),
      this.db()
        .select({
          workerId: workerLocations.workerId,
          lat: workerLocations.lat,
          lng: workerLocations.lng,
          isOnline: workerLocations.isOnline,
          updatedAt: workerLocations.updatedAt,
        })
        .from(workerLocations)
        .where(inArray(workerLocations.workerId, ids)),
    ]);

    const skillsByWorker = groupSkills(skillRows);
    const locationByWorker = new Map(
      locationRows.map((row) => [row.workerId, row]),
    );
    const now = Date.now();

    const cards: PublicWorker[] = [];
    for (const row of rows) {
      const location = locationByWorker.get(row.id);
      const distanceM =
        input.hasCoords && location
          ? Math.round(
              haversineMeters(
                input.lat!,
                input.lng!,
                location.lat,
                location.lng,
              ),
            )
          : null;
      // "Near you" is only a promise we can keep when we know both points.
      if (
        input.hasCoords &&
        (distanceM === null || distanceM > input.radiusKm * 1000)
      ) {
        continue;
      }

      const workerServices = skillsByWorker.get(row.id) ?? [];
      cards.push({
        id: row.id,
        fullName: row.fullName,
        city: row.city,
        avatarUrl: row.avatarUrl,
        ratingAvg: row.ratingAvg,
        ratingCount: row.ratingCount,
        jobsCompleted: row.jobsCompleted,
        joinedAt: row.createdAt.toISOString(),
        isOnline:
          Boolean(location?.isOnline) &&
          now - (location?.updatedAt.getTime() ?? 0) <= PRESENCE_STALE_MS,
        distanceM,
        yearsExperience: workerServices.reduce(
          (max, service) => Math.max(max, service.yearsExperience),
          0,
        ),
        services: workerServices,
      });
    }

    // Rating is the primary order; distance only separates equally-rated pros.
    cards.sort(
      (a, b) =>
        b.ratingAvg - a.ratingAvg ||
        b.ratingCount - a.ratingCount ||
        b.jobsCompleted - a.jobsCompleted ||
        (a.distanceM ?? Number.MAX_SAFE_INTEGER) -
          (b.distanceM ?? Number.MAX_SAFE_INTEGER),
    );

    return cards;
  }

  private async skillsFor(workerIds: string[]) {
    if (workerIds.length === 0) return [];
    return this.db()
      .select({
        workerId: workerSkills.workerId,
        serviceId: services.id,
        name: services.name,
        slug: services.slug,
        yearsExperience: workerSkills.yearsExperience,
      })
      .from(workerSkills)
      .innerJoin(services, eq(workerSkills.serviceId, services.id))
      .where(
        and(
          inArray(workerSkills.workerId, workerIds),
          eq(workerSkills.isActive, true),
          eq(services.isActive, true),
        ),
      )
      .orderBy(desc(workerSkills.yearsExperience), asc(services.name));
  }
}

function groupSkills(
  rows: Array<{
    workerId: string;
    serviceId: string;
    name: string;
    slug: string;
    yearsExperience: number;
  }>,
): Map<string, PublicWorkerService[]> {
  const byWorker = new Map<string, PublicWorkerService[]>();
  for (const row of rows) {
    const list = byWorker.get(row.workerId) ?? [];
    list.push({
      id: row.serviceId,
      name: row.name,
      slug: row.slug,
      yearsExperience: row.yearsExperience,
    });
    byWorker.set(row.workerId, list);
  }
  return byWorker;
}

/**
 * A reviewer's display name. Phone-first accounts store the number as `name`,
 * so those (and empty names) collapse to a neutral label instead of leaking a
 * phone number into a public profile.
 */
function publicAuthorName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed || /^\+?\d[\d\s-]{6,}$/.test(trimmed)) return 'SERVISO customer';
  return trimmed.split(/\s+/)[0] ?? 'SERVISO customer';
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}
