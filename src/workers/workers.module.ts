import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DbModule } from '../db/db.module';
import { WorkersController } from './workers.controller';
import { PublicWorkersController } from './public-workers.controller';
import { PublicWorkersService } from './public-workers.service';
import { CommonModule } from '../common/common.module';
import { WorkersService } from './workers.service';

@Module({
  imports: [DbModule, AuthModule, CommonModule],
  controllers: [WorkersController, PublicWorkersController],
  providers: [WorkersService, PublicWorkersService],
  exports: [WorkersService, PublicWorkersService],
})
export class WorkersModule {}
