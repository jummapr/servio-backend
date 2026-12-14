import 'reflect-metadata';
import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/guards/auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/guards/roles.decorator';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { SessionUser } from '../auth/guards/request';
import { BroadcastsService } from './broadcasts.service';

/**
 * A06 — broadcast composer (docs/05 §5).
 * POST /api/v1/admin/notifications/broadcast { audience, title, body, city? }
 * GET  /api/v1/admin/notifications/broadcast/history
 */
@Controller('api/v1/admin/notifications')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
export class AdminBroadcastController {
  constructor(private readonly broadcasts: BroadcastsService) {}

  @Post('broadcast')
  send(@CurrentUser() user: SessionUser, @Body() body: unknown) {
    return this.broadcasts.send(user.id, body);
  }

  @Get('broadcast/history')
  history(@Query('limit') limit?: string) {
    const l = Number(limit);
    return this.broadcasts.history(Number.isFinite(l) ? l : 50);
  }
}
