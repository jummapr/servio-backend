import 'reflect-metadata';
import { Injectable } from '@nestjs/common';
import { and, desc, eq, or } from 'drizzle-orm';
import { z } from 'zod';
import { DrizzleService } from '../db/drizzle.service';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import { broadcasts, user, workers } from '../db/index';
import { ValidationError } from '../common/errors';
import { PushService } from '../realtime/push.service';

type Db = NodePgDatabase<typeof schema>;

export const broadcastSchema = z.object({
  audience: z.enum(['customer', 'worker', 'all']),
  city: z.string().trim().max(80).optional(),
  title: z.string().trim().min(1).max(160),
  body: z.string().trim().min(1).max(2000),
  type: z.string().trim().max(20).default('broadcast'),
});

/**
 * A06 — broadcast composer (docs/02 C3.5). Target customers/workers (optionally
 * by city) → persist a `broadcasts` history row → push to their devices.
 *
 * Live in-app delivery rides the Convex mirror of the `broadcasts` row (the
 * sync listener publishes it) plus each recipient's notification inbox.
 */
@Injectable()
export class BroadcastsService {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly push: PushService,
  ) {}

  private db(): Db {
    return this.drizzle.get();
  }

  async send(sentById: string, input: unknown) {
    const parsed = broadcastSchema.safeParse(input);
    if (!parsed.success) {
      throw new ValidationError(
        'Invalid input data',
        parsed.error.issues.map((issue) => ({
          field: issue.path.join('.') || '(body)',
          message: issue.message,
        })),
      );
    }
    const dto = parsed.data;

    const targetUserIds = await this.resolveAudience(dto.audience, dto.city);

    // Persist history first (append-only audit of what was sent).
    const [row] = await this.db()
      .insert(broadcasts)
      .values({
        audience: dto.audience,
        city: dto.city ?? null,
        serviceId: null,
        title: dto.title,
        body: dto.body,
        type: dto.type,
        sentById,
        recipientCount: targetUserIds.length,
      })
      .returning();

    // Fan out push to the audience's devices. The persisted row above is
    // mirrored to Convex by the sync listener for live/history display.
    void this.push
      .pushToUsers(targetUserIds, {
        title: dto.title,
        body: dto.body,
        // Announcements are not job-scoped, so they deliberately have no deep
        // link — tapping one just opens the app.
        type: 'broadcast',
        data: { broadcastId: row!.id },
      })
      .catch(() => undefined);

    return { broadcastId: row!.id, recipientCount: targetUserIds.length };
  }

  async history(limit = 50) {
    return this.db()
      .select()
      .from(broadcasts)
      .orderBy(desc(broadcasts.createdAt))
      .limit(Math.min(Math.max(limit, 1), 200));
  }

  /** Resolve target user ids: by role (user table) + optional city filter. */
  private async resolveAudience(
    audience: string,
    city?: string,
  ): Promise<string[]> {
    const conds = [];
    if (audience === 'customer' || audience === 'all')
      conds.push(eq(user.role, 'customer'));
    if (audience === 'worker' || audience === 'all')
      conds.push(eq(user.role, 'worker'));
    if (conds.length === 0) return [];

    // Workers by city: look up worker.userId for the city, intersect with role.
    // A-H3 fix: use `or` not `and` — `and(role='customer', role='worker')` is
    // unsatisfiable and made `audience=all` broadcast to 0 users.
    const whereClause =
      conds.length === 1
        ? conds[0]
        : conds.length > 1
          ? or(...conds)
          : undefined;
    const roleRows = await this.db()
      .select({ id: user.id })
      .from(user)
      .where(whereClause)
      .limit(500);
    const roleIds = new Set(roleRows.map((r) => r.id));

    let cityIds: Set<string> | null = null;
    if (city) {
      const workersByCity = await this.db()
        .select({ userId: workers.userId })
        .from(workers)
        .where(eq(workers.city, city))
        .limit(500);
      cityIds = new Set(workersByCity.map((w) => w.userId));
    }

    const result: string[] = [];
    for (const id of roleIds) {
      if (cityIds === null || cityIds.has(id)) result.push(id);
    }
    return result;
  }
}
