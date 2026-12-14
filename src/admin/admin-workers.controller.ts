import 'reflect-metadata';
import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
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
import { AdminWorkersService } from './admin-workers.service';

/**
 * W06 — admin worker directory + KYC review queue (docs/05 §5).
 * Admin role only.
 */
@Controller('api/v1/admin/workers')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
@ApiTags('Admin · Workers & KYC')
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
export class AdminWorkersController {
  constructor(private readonly admin: AdminWorkersService) {}

  /** GET /api/v1/admin/workers?kyc=pending&status=active */
  @Get()
  @ApiOperation({
    summary: 'Worker directory / KYC queue',
    description:
      'List workers with optional `kyc` (pending/approved/rejected) and `status` (active/suspended/blocked) filters. The KYC queue is `?kyc=pending`.',
  })
  @ApiQuery({
    name: 'kyc',
    required: false,
    enum: ['pending', 'approved', 'rejected'],
  })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['active', 'suspended', 'blocked'],
  })
  @ApiResponse({
    status: 200,
    description: 'Workers',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          userId: { type: 'string' },
          fullName: { type: 'string' },
          city: { type: 'string' },
          kycStatus: { type: 'string' },
          status: { type: 'string' },
          ratingAvg: { type: 'number' },
          jobsCompleted: { type: 'integer' },
        },
      },
    },
  })
  list(@Query('kyc') kyc?: string, @Query('status') status?: string) {
    return this.admin.listWorkers({ kyc, status });
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Full worker dossier',
    description:
      'Worker profile + KYC documents + skills + payout bank + dues — the admin review screen data.',
  })
  @ApiParam({
    name: 'id',
    schema: {
      type: 'string',
      format: 'uuid',
      description: 'Worker id (not user id)',
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Worker dossier',
    schema: {
      description: 'Worker row + documents + skills + bank + duesPaisa',
    },
  })
  @ApiResponse({ status: 404, description: 'Worker not found' })
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.admin.workerDetail(id);
  }

  /** POST /api/v1/admin/workers/:id/kyc { action: approve|reject, reason? } */
  @Post(':id/kyc')
  @ApiOperation({
    summary: 'Approve / reject a worker’s KYC',
    description:
      '`approve` settles every pending KYC document to `approved` and flips the worker’s `kycStatus=approved` (they become matchable). `reject` settles docs to `rejected`, sets `kycStatus=rejected` with the reason (the worker can fix and resubmit — new docs start pending again).',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['approve', 'reject'] },
        reason: { type: 'string', maxLength: 500 },
      },
      example: { action: 'approve' },
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Decision applied',
    schema: { example: { workerId: 'wk…', kycStatus: 'approved' } },
  })
  @ApiResponse({ status: 404, description: 'Worker not found' })
  decideKyc(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: SessionUser,
    @Body() body: unknown,
  ) {
    return this.admin.decideKyc(id, user.id, body);
  }

  /** PATCH /api/v1/admin/workers/:id/status { status: active|suspended|blocked } */
  @Patch(':id/status')
  @ApiOperation({
    summary: 'Set worker status (active / suspended / blocked)',
    description:
      'Controls matchability: blocked/suspended workers are excluded from candidate queries. Suspended/blocked accounts also stop new matches immediately.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['status'],
      properties: {
        status: { type: 'string', enum: ['active', 'suspended', 'blocked'] },
      },
      example: { status: 'blocked' },
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Updated',
    schema: { example: { id: 'w…', status: 'blocked' } },
  })
  @ApiResponse({ status: 404, description: 'Worker not found' })
  setStatus(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.admin.setWorkerStatus(id, body);
  }
}
