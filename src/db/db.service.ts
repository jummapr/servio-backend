import 'reflect-metadata';
import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { CONFIG } from '../config/config.module';
import type { AppConfig } from '../config/config';

const PROBE_TIMEOUT_MS = 15000;
const CONNECT_TIMEOUT_MS = 12000;

/**
 * Thin connection-pool + liveness probe over `pg`, wired from the validated
 * DATABASE_URL. Drizzle schema/migrations layer arrives later (F06) — this
 * service exists so health checks (F03) can answer "is the database there?"
 * without coupling the app's boot to the DB being reachable.
 *
 * The pool is created lazily on first use, so a database that is down does not
 * prevent the API from booting: readiness reports 503 as long as the ping
 * fails, and Nest calls nothing at startup that touches the DB.
 */
@Injectable()
export class DbService {
  private poolInstance?: Pool;

  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  /**
   * Pings the database with a bounded wait (SELECT 1). Resolves when the DB
   * answers; rejects when it is unreachable or slower than the timeout.
   */
  async probe(timeoutMs: number = PROBE_TIMEOUT_MS): Promise<void> {
    const pool = this.pool();
    let timer: NodeJS.Timeout | undefined;

    try {
      await Promise.race([
        pool.query('SELECT 1'),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(new Error(`database ping timed out after ${timeoutMs}ms`)),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** The underlying pool; used by health now and Drizzle wiring later. */
  pool(): Pool {
    if (!this.poolInstance) {
      this.poolInstance = new Pool({
        connectionString: this.config.databaseUrl,
        connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
        max: 4,
      });
    }
    return this.poolInstance;
  }

  /** Graceful shutdown hook — closes the pool when Nest tears down. */
  async onApplicationShutdown(): Promise<void> {
    if (this.poolInstance) {
      await this.poolInstance.end();
    }
  }
}
