import 'reflect-metadata';
import { Injectable } from '@nestjs/common';
import { desc } from 'drizzle-orm';
import { DrizzleService } from '../db/drizzle.service';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import { auditLog } from '../db/index';

type Db = NodePgDatabase<typeof schema>;

/**
 * U08 — write-only sink for the append-only audit trail.
 *
 * Every authentication/account event lands here via Better Auth `databaseHooks`
 * (auth.ts): session created/deleted, account linked. Admin ops (Phase 7) will
 * reuse this service. Rows are never updated or deleted by design — the
 * append-only guarantee (docs/04 §6, "audit/ledger rows never deleted").
 */
@Injectable()
export class AuditService {
  constructor(private readonly drizzle: DrizzleService) {}

  private db(): Db {
    return this.drizzle.get();
  }

  async record(input: {
    actorId?: string | null;
    action: string;
    entityType?: string;
    entityId?: string;
    metadata?: Record<string, unknown>;
    ipAddress?: string | null;
  }): Promise<void> {
    await this.db()
      .insert(auditLog)
      .values({
        actorId: input.actorId ?? null,
        action: input.action,
        entityType: input.entityType ?? null,
        entityId: input.entityId ?? null,
        metadata: input.metadata ?? {},
        ipAddress: input.ipAddress ?? null,
      })
      .onConflictDoNothing(); // idempotent best-effort sink — never throw into auth flows
  }

  /** Admin-facing listing (Phase 7 will add pagination/filtering). */
  list(limit = 200) {
    return this.db()
      .select()
      .from(auditLog)
      .orderBy(desc(auditLog.createdAt))
      .limit(Math.min(Math.max(limit, 1), 1000));
  }
}
