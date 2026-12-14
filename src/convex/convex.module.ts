import 'reflect-metadata';
import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '../config/config.module';
import { DbModule } from '../db/db.module';
import { ConvexService } from './convex.service';
import { ConvexSyncService } from './convex-sync.service';
import { ConvexSyncListener } from './convex-sync.listener';

/**
 * Wires the PostgreSQL → Convex mirror once for the whole application.
 *
 * `ConvexSyncListener` installs the database triggers and consumes their
 * notifications; `ConvexSyncService` maps a changed row to its Convex
 * projection (also used by the backfill script). Global so feature modules do
 * not need to import the plumbing just to read live data.
 */
@Global()
@Module({
  imports: [ConfigModule, DbModule],
  providers: [ConvexService, ConvexSyncService, ConvexSyncListener],
  exports: [ConvexService, ConvexSyncService],
})
export class ConvexModule {}
