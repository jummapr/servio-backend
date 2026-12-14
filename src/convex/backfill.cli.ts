import 'reflect-metadata';
import 'dotenv/config';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigModule } from '../config/config.module';
import { DbModule } from '../db/db.module';
import { ConvexService } from './convex.service';
import { ConvexSyncService } from './convex-sync.service';

type MirrorTable =
  | 'workers'
  | 'worker_locations'
  | 'requests'
  | 'request_offers'
  | 'jobs'
  | 'job_status_events'
  | 'chat_messages'
  | 'notifications'
  | 'broadcasts';

/**
 * Backfill ordering matters: requests before offers (offers embed request
 * context), workers before locations (locations embed worker facts). Jobs and
 * their events are independent of offers.
 */
const TABLES: MirrorTable[] = [
  'workers',
  'worker_locations',
  'requests',
  'request_offers',
  'jobs',
  'job_status_events',
  'chat_messages',
  'notifications',
  'broadcasts',
];

@Module({
  imports: [ConfigModule, DbModule],
  providers: [ConvexService, ConvexSyncService],
})
class BackfillModule {}

/**
 * `npm run convex:backfill [table …]`
 *
 * Idempotently copies existing PostgreSQL rows into the Convex projection using
 * the same mappers as the live trigger path. Safe to re-run at any time; the
 * live listener keeps working while it runs.
 */
async function main(): Promise<void> {
  const requested = process.argv.slice(2).filter((arg) => !arg.startsWith('-'));
  const unknown = requested.filter(
    (table) => !TABLES.includes(table as MirrorTable),
  );
  if (unknown.length > 0) {
    throw new Error(
      `Unknown table(s): ${unknown.join(', ')}. Valid: ${TABLES.join(', ')}`,
    );
  }
  const tables = requested.length > 0 ? (requested as MirrorTable[]) : TABLES;

  const app = await NestFactory.createApplicationContext(BackfillModule, {
    logger: ['error', 'warn', 'log'],
  });
  try {
    const sync = app.get(ConvexSyncService);
    let grandTotal = 0;
    for (const table of tables) {
      const count = await sync.backfill(table);
      grandTotal += count;
      console.log(`[convex:backfill] ${table}: ${count} row(s)`);
    }
    console.log(`[convex:backfill] done — ${grandTotal} row(s) mirrored`);
  } finally {
    await app.close();
  }
}

void main().catch((error: unknown) => {
  console.error('[convex:backfill] failed:', error);
  process.exitCode = 1;
});
