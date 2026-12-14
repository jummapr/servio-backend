import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DbModule } from '../db/db.module';
import { UsersController } from './users.controller';

@Module({
  imports: [AuthModule, DbModule],
  controllers: [UsersController],
})
export class UsersModule {}
