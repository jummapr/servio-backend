import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { ConfigModule } from '../config/config.module';
import { DbService } from './db.service';
import { DrizzleService } from './drizzle.service';

@Module({
  imports: [ConfigModule],
  providers: [DbService, DrizzleService],
  exports: [DbService, DrizzleService],
})
export class DbModule {}
