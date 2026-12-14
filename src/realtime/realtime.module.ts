import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ConfigModule } from '../config/config.module';
import { DbModule } from '../db/db.module';
import { ChatService } from './chat.service';
import { ApnsService } from './apns.service';
import { DevicesService } from './devices.service';
import { PushService } from './push.service';
import { SmsService } from './sms.service';
import { DevicesController } from './devices.controller';
import { ChatController } from './chat.controller';

/**
 * Messaging side of the realtime stack: chat persistence, push (FCM/APNs) and
 * the SMS fallback for critical events.
 *
 * Live fan-out is no longer a socket in this process — every mirrored row is
 * pushed to Convex by the sync listener (`src/convex`), and the apps subscribe
 * to Convex queries directly.
 */
@Module({
  // ConfigModule supplies the FCM/APNs credentials PushService and ApnsService
  // inject; it is not global, so it has to be imported here explicitly.
  imports: [ConfigModule, DbModule, AuthModule],
  controllers: [DevicesController, ChatController],
  providers: [ChatService, DevicesService, ApnsService, PushService, SmsService],
  exports: [ChatService, DevicesService, PushService, SmsService],
})
export class RealtimeModule {}
