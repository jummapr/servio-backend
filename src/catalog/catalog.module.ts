import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DbModule } from '../db/db.module';
import { CatalogController } from './catalog.controller';
import { AdminCatalogController } from './admin-catalog.controller';
import { CatalogService, ServiceQuestionsService } from './catalog.service';

@Module({
  imports: [DbModule, AuthModule],
  controllers: [CatalogController, AdminCatalogController],
  providers: [CatalogService, ServiceQuestionsService],
  exports: [CatalogService],
})
export class CatalogModule {}
