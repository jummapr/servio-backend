import 'reflect-metadata';
import { Body, Controller, Delete, Post, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/guards/auth.guard';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { SessionUser } from '../auth/guards/request';
import { DevicesService } from './devices.service';

/**
 * RT03 — device registration for FCM push (docs/05 §4 app surface).
 * POST /api/v1/devices { platform, fcmToken, appVersion? }
 * DELETE /api/v1/devices { fcmToken }
 */
@Controller('api/v1/devices')
@UseGuards(AuthGuard)
@ApiTags('Devices')
@ApiBearerAuth()
export class DevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Post()
  @ApiOperation({
    summary: 'Register this device for push',
    description:
      'Idempotent upsert keyed on (user, token). Android sends the raw FCM registration token, iOS the raw APNs device token; `platform` decides the transport.',
  })
  @ApiResponse({ status: 201, description: 'Device registered' })
  register(@CurrentUser() user: SessionUser, @Body() body: unknown) {
    return this.devices.register(user.id, body);
  }

  @Delete()
  @ApiOperation({
    summary: 'Unregister this device',
    description:
      'Called on sign-out so this phone stops receiving the previous account’s push. Scoped to the calling user.',
  })
  @ApiResponse({
    status: 200,
    description: 'Removed',
    schema: {
      type: 'object',
      properties: { removed: { type: 'integer', example: 1 } },
    },
  })
  unregister(@CurrentUser() user: SessionUser, @Body() body: unknown) {
    return this.devices.unregister(user.id, body);
  }
}
