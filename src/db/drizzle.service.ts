import 'reflect-metadata';
import { Injectable, Inject } from '@nestjs/common';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { DbService } from './db.service';
import * as schema from './index';

export const DRIZZLE = Symbol.for('SERVIO_DRIZZLE');

/**
 * Typed Drizzle database handle over the shared pg pool.
 *
 * Created lazily on first use (the pool itself is lazy too), so the API can
 * boot while the database is unreachable. Once created, the same instance is
 * returned for the process lifetime.
 */
@Injectable()
export class DrizzleService {
  private instance?: NodePgDatabase<typeof schema>;

  constructor(@Inject(DbService) private readonly dbService: DbService) {}

  /** The typed, queryable Drizzle instance. */
  get(): NodePgDatabase<typeof schema> {
    if (!this.instance) {
      this.instance = drizzle(this.dbService.pool(), { schema });
    }
    return this.instance;
  }
}
