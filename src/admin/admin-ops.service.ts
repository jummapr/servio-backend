import 'reflect-metadata';
import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, gte, sql } from 'drizzle-orm';
import { DrizzleService } from '../db/drizzle.service';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import { requests, jobs, payments, ratings, featureFlags } from '../db/index';
import { ConflictError } from '../common/errors';

type Db = NodePgDatabase<typeof schema>;

/**
 * Phase 7 — admin/ops service.
 *
 * A02 metrics: plain aggregate queries over the business tables (requests,
 * jobs, payments, ratings).
 * A04 jobs explorer: filters + CSV serialization.
 * A08 feature flags: key/value kill switches.
 */
@Injectable()
export class AdminOpsService {
  constructor(private readonly drizzle: DrizzleService) {}

  private db(): Db {
    return this.drizzle.get();
  }

  // ------------------------------------------------------------------
  // A02 — dashboard metrics
  // ------------------------------------------------------------------
  async dashboardMetrics(from = new Date(Date.now() - 30 * 24 * 3600_000)) {
    const [totalRow] = await this.db()
      .select({ n: count() })
      .from(requests)
      .where(gte(requests.createdAt, from));
    const total = Number(totalRow?.n ?? 0);

    const [acceptedRow] = await this.db()
      .select({ n: count() })
      .from(jobs)
      .where(gte(jobs.createdAt, from));
    const accepted = Number(acceptedRow?.n ?? 0);

    const [completedRow] = await this.db()
      .select({ n: count() })
      .from(jobs)
      .where(and(eq(jobs.status, 'completed'), gte(jobs.createdAt, from)));
    const completed = Number(completedRow?.n ?? 0);

    const [quoteApprovedRow] = await this.db()
      .select({ n: count() })
      .from(jobs)
      .where(
        and(
          sql`${jobs.status} IN ('quote_approved','start_pending','in_progress','completion_pending','completed')`,
          gte(jobs.createdAt, from),
        ),
      );
    const quoteApproved = Number(quoteApprovedRow?.n ?? 0);

    const [gmvRow] = await this.db()
      .select({
        gmv: sql<number>`coalesce(sum(${payments.amountPaisa}), 0)`,
        commission: sql<number>`coalesce(sum(${payments.commissionPaisa}), 0)`,
      })
      .from(payments)
      .where(and(eq(payments.status, 'paid'), gte(payments.createdAt, from)));

    const [ratingRow] = await this.db()
      .select({ avg: sql<number>`coalesce(avg(${ratings.stars}), 0)` })
      .from(ratings)
      .where(gte(ratings.createdAt, from));

    return {
      period: { from: from.toISOString(), to: new Date().toISOString() },
      requests: total,
      requestsAccepted: accepted,
      acceptRatePct: total ? round2((accepted / total) * 100) : 0,
      jobsCompleted: completed,
      quoteApproveRatePct: accepted
        ? round2((quoteApproved / accepted) * 100)
        : 0,
      gmvPaisa: Number(gmvRow?.gmv ?? 0),
      commissionPaisa: Number(gmvRow?.commission ?? 0),
      avgRating: round2(Number(ratingRow?.avg ?? 0)),
    };
  }

  /** Request→accepted→quote-approved→started→completed→rated funnel. */
  async funnel(from = new Date(Date.now() - 30 * 24 * 3600_000)) {
    const [totalRow] = await this.db()
      .select({ n: count() })
      .from(requests)
      .where(gte(requests.createdAt, from));
    const total = Number(totalRow?.n ?? 0);

    const rows = await this.db()
      .select({ status: jobs.status, n: count() })
      .from(jobs)
      .where(gte(jobs.createdAt, from))
      .groupBy(jobs.status);
    const get = (s: string) => Number(rows.find((r) => r.status === s)?.n ?? 0);
    const beyond = (...list: string[]) => list.reduce((a, s) => a + get(s), 0);

    const [ratedRow] = await this.db()
      .select({ n: count() })
      .from(ratings)
      .where(gte(ratings.createdAt, from));
    const rated = Number(ratedRow?.n ?? 0);

    return {
      requests: total,
      accepted: beyond(
        'quote_pending',
        'quote_submitted',
        'quote_approved',
        'start_pending',
        'in_progress',
        'completion_pending',
        'completed',
      ),
      quoteApproved: beyond(
        'quote_approved',
        'start_pending',
        'in_progress',
        'completion_pending',
        'completed',
      ),
      started: beyond('in_progress', 'completion_pending', 'completed'),
      completed: get('completed'),
      rated,
    };
  }

  // ------------------------------------------------------------------
  // A04 — jobs explorer + CSV
  // ------------------------------------------------------------------
  async exploreJobs(filters: {
    status?: string;
    serviceId?: string;
    from?: string;
    limit?: number;
  }) {
    const conds = [];
    if (filters.status) conds.push(eq(jobs.status, filters.status));
    if (filters.serviceId) conds.push(eq(jobs.serviceId, filters.serviceId));
    if (filters.from) conds.push(gte(jobs.createdAt, new Date(filters.from)));
    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
    return this.db()
      .select({
        id: jobs.id,
        requestId: jobs.requestId,
        customerId: jobs.customerId,
        workerId: jobs.workerId,
        serviceId: jobs.serviceId,
        status: jobs.status,
        quotePaisa: jobs.quotePaisa,
        createdAt: jobs.createdAt,
        completedAt: jobs.completedAt,
        paymentMethod: jobs.paymentMethod,
      })
      .from(jobs)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(jobs.createdAt))
      .limit(limit);
  }

  /** CSV serialization used by the export endpoint (docs/05 §5). */
  toCsv(rows: Array<Record<string, unknown>>): string {
    if (rows.length === 0) return 'no rows';
    const header = Object.keys(rows[0]!);
    const lines = rows.map((r) =>
      header
        .map((k) => {
          const s = serializeCell(r[k]);
          return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        })
        .join(','),
    );
    return [header.join(','), ...lines].join('\n');
  }

  // ------------------------------------------------------------------
  // A08 — feature flags / kill switches
  // ------------------------------------------------------------------
  async listFlags() {
    return this.db()
      .select()
      .from(featureFlags)
      .orderBy(desc(featureFlags.updatedAt));
  }

  async getFlag(key: string) {
    const row = await this.db()
      .select()
      .from(featureFlags)
      .where(eq(featureFlags.key, key))
      .limit(1)
      .then((r) => r[0] ?? null);
    return row ?? { key, enabled: true };
  }

  async setFlag(
    key: string,
    enabled: boolean,
    description: string | undefined,
    actorId: string,
  ) {
    const rows = await this.db()
      .insert(featureFlags)
      .values({
        key,
        enabled,
        description: description ?? null,
        updatedBy: actorId,
      })
      .onConflictDoUpdate({
        target: featureFlags.key,
        set: { enabled, description: description ?? null, updatedBy: actorId },
      })
      .returning();
    return rows[0]!;
  }

  /** Used by REST controllers: a false kill switch → 409 for that write path. */
  async assertFlagOn(key: string): Promise<void> {
    const flag = await this.getFlag(key);
    if (!flag.enabled) {
      throw new ConflictError(`Temporarily disabled by operations (${key})`);
    }
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Safe CSV cell serialization (objects → JSON, never [object Object]). */
function serializeCell(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  if (v === null || v === undefined) return '';
  if (v !== null && typeof v === 'object') return JSON.stringify(v);
  return String(v);
}
