import 'reflect-metadata';
import {
  Inject,
  Injectable,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { Client } from 'pg';
import { CONFIG, LOGGER } from '../config/config.module';
import type { AppConfig } from '../config/config';
import type { Logger } from 'pino';
import { DbService } from '../db/db.service';
import { ConvexService } from './convex.service';
import { ConvexSyncService } from './convex-sync.service';

const CHANNEL = 'servio_convex_sync';

/**
 * Tables whose commits feed the live projection. `worker_locations` has no
 * `id` column, so the trigger is told which column identifies the row.
 */
const TRIGGERED_TABLES: Array<{ table: string; key: string }> = [
  { table: 'workers', key: 'id' },
  { table: 'worker_skills', key: 'id' },
  { table: 'worker_locations', key: 'worker_id' },
  { table: 'requests', key: 'id' },
  { table: 'request_offers', key: 'id' },
  { table: 'jobs', key: 'id' },
  { table: 'job_status_events', key: 'id' },
  { table: 'chat_messages', key: 'id' },
  { table: 'notifications', key: 'id' },
  { table: 'broadcasts', key: 'id' },
];

const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

interface SyncSignal {
  table: string;
  id: string;
}

/**
 * PostgreSQL → Convex change feed.
 *
 * Rather than sprinkling `convex.upsert…` calls through every service (and
 * risking drift on the one path someone forgets), the database itself emits a
 * notification after every committed insert/update on the mirrored tables.
 * Trigger notifications are transactional: a rolled-back booking never leaks
 * into the live projection, and admin/sweeper writes are covered for free.
 *
 * Delivery is at-least-once; the Convex upserts are idempotent on the
 * PostgreSQL uuid, so duplicates are harmless. Signals are coalesced per row
 * and drained serially, which also guarantees a slow Convex call cannot apply
 * an older snapshot after a newer one.
 */
@Injectable()
export class ConvexSyncListener implements OnModuleInit, OnApplicationShutdown {
  private client: Client | null = null;
  private stopped = false;
  private reconnectDelay = RECONNECT_MIN_MS;
  private reconnectTimer?: NodeJS.Timeout;
  private readonly pending = new Map<string, SyncSignal>();
  private draining = false;

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly db: DbService,
    private readonly convex: ConvexService,
    private readonly sync: ConvexSyncService,
  ) {}

  onModuleInit(): void {
    if (!this.convex.enabled) return;
    // Never block API boot on the database/Convex: the listener self-heals.
    void this.start();
  }

  private async start(): Promise<void> {
    await this.installTriggers();
    await this.connect();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const client = this.client;
    this.client = null;
    if (client) {
      try {
        await client.end();
      } catch {
        // Connection may already be gone; shutdown must still complete.
      }
    }
  }

  /**
   * Idempotent trigger installation. Kept in code (rather than a migration) so
   * every environment — including existing databases — self-heals on boot.
   * DDL only runs when Convex is configured.
   */
  private async installTriggers(): Promise<void> {
    try {
      await this.db.pool().query(`
        CREATE OR REPLACE FUNCTION servio_convex_sync_notify()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        DECLARE payload text;
        BEGIN
          payload := json_build_object(
            'table', TG_TABLE_NAME,
            'id', to_jsonb(NEW)->>TG_ARGV[0]
          )::text;
          PERFORM pg_notify('${CHANNEL}', payload);
          RETURN NEW;
        END;
        $$;
      `);

      for (const { table, key } of TRIGGERED_TABLES) {
        await this.db.pool().query(`
          DROP TRIGGER IF EXISTS servio_convex_sync ON "${table}";
          CREATE TRIGGER servio_convex_sync
          AFTER INSERT OR UPDATE ON "${table}"
          FOR EACH ROW
          EXECUTE FUNCTION servio_convex_sync_notify('${key}');
        `);
      }
      this.logger.info('Convex sync triggers installed');
    } catch (error) {
      this.logger.error(
        { err: error },
        'Could not install Convex sync triggers — live projection will not update',
      );
    }
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    const client = new Client({ connectionString: this.config.databaseUrl });

    client.on('notification', (message) => {
      if (message.channel !== CHANNEL || !message.payload) return;
      try {
        const signal = JSON.parse(message.payload) as SyncSignal;
        if (typeof signal.table === 'string' && typeof signal.id === 'string') {
          this.enqueue(signal);
        }
      } catch (error) {
        this.logger.warn({ err: error }, 'Malformed Convex sync notification');
      }
    });

    client.on('error', (error) => {
      this.logger.warn({ err: error }, 'Convex sync listener connection error');
      this.scheduleReconnect();
    });

    try {
      await client.connect();
      await client.query(`LISTEN ${CHANNEL}`);
      this.client = client;
      this.reconnectDelay = RECONNECT_MIN_MS;
      this.logger.info(`Listening for ${CHANNEL} changes`);
    } catch (error) {
      this.logger.warn(
        { err: error },
        'Convex sync listener could not connect — retrying',
      );
      try {
        await client.end();
      } catch {
        // ignore
      }
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(delay * 2, RECONNECT_MAX_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.connect();
    }, delay);
    this.reconnectTimer.unref();
  }

  private enqueue(signal: SyncSignal): void {
    this.pending.set(`${signal.table}:${signal.id}`, signal);
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.pending.size > 0) {
        const next = this.pending.entries().next().value as
          [string, SyncSignal] | undefined;
        if (!next) break;
        this.pending.delete(next[0]);
        try {
          await this.sync.syncTable(next[1].table, next[1].id);
        } catch (error) {
          this.logger.warn(
            { err: error, table: next[1].table, id: next[1].id },
            'Convex sync failed for row',
          );
        }
      }
    } finally {
      this.draining = false;
    }
  }
}
