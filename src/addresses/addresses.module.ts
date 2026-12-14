import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ConfigModule } from '../config/config.module';
import { DbModule } from '../db/db.module';
import { AddressesController } from './addresses.controller';
import { AddressesService } from './addresses.service';
import { GeocodeService } from './geocode.service';

@Module({
  imports: [ConfigModule, DbModule, AuthModule],
  controllers: [AddressesController],
  providers: [AddressesService, GeocodeService],
})
export class AddressesModule {}
