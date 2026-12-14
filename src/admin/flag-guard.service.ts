import 'reflect-metadata';
import { Injectable } from '@nestjs/common';
import { DrizzleService } from '../db/drizzle.service';
import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import { featureFlags } from '../db/index';
import { ConflictError } from '../common/errors';

type Db = NodePgDatabase<typeof schema>;

/**
 * A08 — emergency kill-switch guard (docs/02 C3.4).
 *
 * `requests_enabled` and `payments_enabled` gates default ON. When ops flips a
 * key off via the admin flags API, the corresponding write path (request
 * creation / online payment) returns 409 with a clear message. Reads stay
 * allowed so users see why.
 */
@Injectable()
export class FlagGuardService {
  constructor(private readonly drizzle: DrizzleService) {}

  private db(): Db {
    return this.drizzle.get();
  }

  /** Reads a flag's state; flags that were never set default ON. */
  async isOn(key: string): Promise<boolean> {
    const row = await this.db()
      .select()
      .from(featureFlags)
      .where(eq(featureFlags.key, key))
      .limit(1)
      .then((r) => r[0] ?? null);
    return row ? row.enabled : true; // default ON
  }

  async assertOn(key: string): Promise<void> {
    if (!(await this.isOn(key))) {
      throw new ConflictError(`Temporarily disabled by operations (${key})`);
    }
  }
}
