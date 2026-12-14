import 'reflect-metadata';
import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/guards/auth.guard';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { SessionUser } from '../auth/guards/request';
import {
  NotificationsService,
  type NotificationAudience,
} from './notifications.service';

/**
 * `?audience=worker|customer` — which app is reading. Scopes list, unread
 * count and mark-read to that side's types (see NotificationsService);
 * anything else (or omitted) keeps the legacy unscoped behaviour.
 */
function parseAudience(value?: string): NotificationAudience | undefined {
  return value === 'worker' || value === 'customer' ? value : undefined;
}

/**
 * RT02 — the user's in-app notifications (history + unread + read-state).
 * `GET /api/v1/notifications?limit=`, `GET /unread-count`,
 * `PATCH /read` (all) or `PATCH /read/:id`.
 */
@Controller('api/v1/notifications')
@UseGuards(AuthGuard)
@ApiTags('Notifications')
@ApiBearerAuth()
@ApiResponse({
  status: 401,
  description: 'Not authenticated — 401',
  schema: {
    example: { error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } },
  },
})
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @ApiOperation({
    summary: 'My notifications (newest first)',
    description:
      'Persisted in-app notifications. `limit` 1–100 (default 50). Each notification is also delivered live through the Convex notification feed.',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: 'integer',
    description: '1–100, default 50',
  })
  @ApiResponse({
    status: 200,
    description: 'Notifications',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          type: { type: 'string', example: 'request_new' },
          title: { type: 'string' },
          body: { type: 'string', nullable: true },
          data: {
            type: 'object',
            description: 'Typed payload, e.g. { requestId, distanceM }',
          },
          readAt: { type: 'string', format: 'date-time', nullable: true },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
    },
  })
  list(
    @CurrentUser() user: SessionUser,
    @Query('limit') limit?: string,
    @Query('audience') audience?: string,
  ) {
    const parsed = limit ? Number(limit) : 50;
    return this.notifications.list(
      user.id,
      Number.isFinite(parsed) ? parsed : 50,
      parseAudience(audience),
    );
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'Unread notification count' })
  @ApiResponse({
    status: 200,
    description: 'Unread count',
    schema: {
      type: 'object',
      properties: { unread: { type: 'integer' } },
      example: { unread: 3 },
    },
  })
  async unreadCount(
    @CurrentUser() user: SessionUser,
    @Query('audience') audience?: string,
  ) {
    return {
      unread: await this.notifications.unreadCount(
        user.id,
        parseAudience(audience),
      ),
    };
  }

  @Patch('read')
  @ApiOperation({ summary: 'Mark all my notifications as read' })
  @ApiResponse({
    status: 200,
    description: 'Marked',
    schema: {
      type: 'object',
      properties: { read: { type: 'integer', description: 'Number marked' } },
    },
  })
  markAllRead(
    @CurrentUser() user: SessionUser,
    @Query('audience') audience?: string,
  ) {
    return this.notifications.markRead(user.id, undefined, parseAudience(audience));
  }

  @Patch('read/:id')
  @ApiOperation({ summary: 'Mark one notification as read' })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({
    status: 200,
    description: 'Marked',
    schema: { type: 'object', properties: { read: { type: 'integer' } } },
  })
  markOneRead(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('audience') audience?: string,
  ) {
    return this.notifications.markRead(user.id, id, parseAudience(audience));
  }
}
