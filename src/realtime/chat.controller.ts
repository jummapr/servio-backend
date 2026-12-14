import 'reflect-metadata';
import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '../auth/guards/auth.guard';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { SessionUser } from '../auth/guards/request';
import { ChatService } from './chat.service';

/**
 * RT06 — REST chat surface (live updates ride Convex).
 * GET  /api/v1/jobs/:id/chat?limit=   message history
 * POST /api/v1/jobs/:id/chat          send a message
 * GET  /api/v1/jobs/:id/chat/unread   unread count
 * POST /api/v1/jobs/:id/chat/read     mark the other party's messages read
 */
@Controller('api/v1/jobs')
@UseGuards(AuthGuard)
@ApiTags('Chat')
@ApiBearerAuth()
export class ChatController {
  constructor(private readonly chat: ChatService) {}

  @Get(':id/chat')
  @ApiOperation({ summary: 'Chat history for a job (participants only)' })
  history(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('limit') limit?: string,
  ) {
    const l = limit ? Number(limit) : 100;
    return this.chat.history(id, user.id, Number.isFinite(l) ? l : 100);
  }

  @Post(':id/chat')
  @ApiOperation({
    summary: 'Send a chat message (participants only)',
    description:
      'Persists the message and returns the stored row. The Convex projection updates the other party’s thread in real time; no socket is involved.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['text'],
      properties: {
        text: { type: 'string', minLength: 1, maxLength: 2000 },
      },
    },
  })
  send(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { text?: unknown },
  ) {
    return this.chat.send(
      id,
      user.id,
      typeof body?.text === 'string' ? body.text : '',
    );
  }

  @Get(':id/chat/unread')
  @ApiOperation({ summary: 'Unread message count for the current user' })
  async unread(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return { unread: await this.chat.unreadCount(id, user.id) };
  }

  @Post(':id/chat/read')
  @ApiOperation({ summary: "Mark the other party's messages as read" })
  markRead(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.chat.markRead(id, user.id);
  }
}
