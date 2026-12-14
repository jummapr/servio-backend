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
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/guards/auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/guards/roles.decorator';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { SessionUser } from '../auth/guards/request';
import { JobsService } from './jobs.service';

/**
 * J07 — admin job ops (docs/05 §5): cancel after start, dispute.
 */
@Controller('api/v1/admin/jobs')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
@ApiTags('Admin · Jobs')
@ApiBearerAuth()
@ApiResponse({
  status: 401,
  description: 'Not authenticated — 401',
  schema: {
    example: { error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } },
  },
})
@ApiResponse({
  status: 403,
  description: 'Requires admin role — 403',
  schema: {
    example: {
      error: { code: 'FORBIDDEN', message: 'Requires one of roles: admin' },
    },
  },
})
export class AdminJobsController {
  constructor(private readonly jobs: JobsService) {}

  @Get()
  @ApiOperation({
    summary: 'Admin job explorer (list)',
    description:
      'All jobs, newest first, optional status filter. Max 200 rows.',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    description: 'Job status filter',
  })
  @ApiResponse({
    status: 200,
    description: 'Jobs',
    schema: { type: 'array', items: { description: 'Job row' } },
  })
  list(@Query('status') status?: string) {
    return this.jobs.adminList(status);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Admin deep view of a job',
    description:
      'The full job dossier: job row + `timeline` (all `job_status_events`), `evidence`, `rating`, and the worker’s private `feedback` flags (the only place customer-behaviour flags are visible).',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({
    status: 200,
    description: 'Job dossier',
    schema: {
      description: 'Job row + timeline + evidence + rating + feedback',
    },
  })
  @ApiResponse({ status: 404, description: 'Job not found' })
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.jobs.adminDetail(id);
  }

  @Post(':id/action')
  @ApiOperation({
    summary: 'Admin ops action on a job (cancel after start / dispute)',
    description:
      '`cancel_after_start` → `cancelled_after_start` (contested post-start cancellation); `dispute` → `disputed`. Both write the immutable status event with the admin as actor and an optional note.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['cancel_after_start', 'dispute'] },
        note: {
          type: 'string',
          description:
            'Optional admin note (stored on the cancellation reason / event metadata)',
        },
      },
      example: {
        action: 'dispute',
        note: 'Customer reported damage after completion',
      },
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Applied',
    schema: { example: { id: 'job…', status: 'disputed' } },
  })
  @ApiResponse({
    status: 409,
    description: 'State machine rejects the transition',
  })
  act(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: SessionUser,
    @Body() body: { action: 'cancel_after_start' | 'dispute'; note?: string },
  ) {
    const action =
      body?.action === 'dispute' ? 'dispute' : 'cancel_after_start';
    return this.jobs.adminAction(
      id,
      user.id,
      action,
      typeof body?.note === 'string' && body.note ? body.note : undefined,
    );
  }
}
