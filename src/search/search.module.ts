import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { WorkersModule } from '../workers/workers.module';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';

@Module({
  imports: [CatalogModule, WorkersModule],
  controllers: [SearchController],
  providers: [SearchService],
})
export class SearchModule {}
