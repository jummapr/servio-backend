import 'reflect-metadata';
import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  Query,
  Res,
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
import type { Response } from 'express';
import { AuthGuard } from '../auth/guards/auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/guards/roles.decorator';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { SessionUser } from '../auth/guards/request';
import { AdminOpsService } from './admin-ops.service';
import { AuditService } from '../audit/audit.service';

/**
 * Phase 7 — admin ops controllers:
 * A02 metrics            GET  /api/v1/admin/metrics/dashboard   (+ /funnel)
 * A04 jobs explorer      GET  /api/v1/admin/jobs /:id /export
 * A08 feature flags      GET/PATCH /api/v1/admin/flags[/:key]
 * A09 audit logs         GET  /api/v1/admin/audit-logs
 */
@Controller('api/v1/admin')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
@ApiTags('Admin · Ops')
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
export class AdminOpsController {
  constructor(
    private readonly ops: AdminOpsService,
    private readonly audit: AuditService,
  ) {}

  // ---- A02 ----
  @Get('metrics/dashboard')
  @ApiOperation({
    summary: 'Dashboard KPIs (requests, accept %, GMV, commission, avg rating)',
    description:
      'Aggregate metrics over the last `days` (default 30): requests, requestsAccepted, acceptRatePct, jobsCompleted, quoteApproveRatePct, gmvPaisa, commissionPaisa, avgRating.',
  })
  @ApiQuery({
    name: 'days',
    required: false,
    type: 'integer',
    description: 'Look-back window in days (default 30)',
  })
  @ApiResponse({
    status: 200,
    description: 'KPIs',
    schema: {
      type: 'object',
      properties: {
        period: {
          type: 'object',
          properties: {
            from: { type: 'string', format: 'date-time' },
            to: { type: 'string', format: 'date-time' },
          },
        },
        requests: { type: 'integer' },
        requestsAccepted: { type: 'integer' },
        acceptRatePct: { type: 'number' },
        jobsCompleted: { type: 'integer' },
        quoteApproveRatePct: { type: 'number' },
        gmvPaisa: { type: 'integer' },
        commissionPaisa: { type: 'integer' },
        avgRating: { type: 'number' },
      },
    },
  })
  dashboardMetrics(@Query('days') days?: string) {
    const d = Number(days);
    const from = new Date(
      Date.now() - (Number.isFinite(d) && d > 0 ? d : 30) * 24 * 3600_000,
    );
    return this.ops.dashboardMetrics(from);
  }

  @Get('metrics/funnel')
  @ApiOperation({
    summary:
      'Conversion funnel (request → accepted → quote-approved → started → completed → rated)',
    description:
      'Stage counts over the last `days` (default 30) — the documented funnel for A02.',
  })
  @ApiQuery({ name: 'days', required: false, type: 'integer' })
  @ApiResponse({
    status: 200,
    description: 'Funnel',
    schema: {
      type: 'object',
      properties: {
        requests: { type: 'integer' },
        accepted: { type: 'integer' },
        quoteApproved: { type: 'integer' },
        started: { type: 'integer' },
        completed: { type: 'integer' },
        rated: { type: 'integer' },
      },
    },
  })
  funnel(@Query('days') days?: string) {
    const d = Number(days);
    const from = new Date(
      Date.now() - (Number.isFinite(d) && d > 0 ? d : 30) * 24 * 3600_000,
    );
    return this.ops.funnel(from);
  }

  // ---- A04 ----
  @Get('jobs')
  @ApiOperation({
    summary: 'Jobs explorer (filters + pagination via limit)',
    description:
      'Filtered job list (status / serviceId / from date), newest first. 1–500 rows (default 100).',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    description: 'Job status filter',
  })
  @ApiQuery({
    name: 'serviceId',
    required: false,
    description: 'Service (category) id',
  })
  @ApiQuery({
    name: 'from',
    required: false,
    description: 'Only jobs created at/after this ISO date-time',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: 'integer',
    description: '1–500, default 100',
  })
  @ApiResponse({
    status: 200,
    description:
      'Jobs (projected columns: id, requestId, customerId, workerId, serviceId, status, quotePaisa, createdAt, completedAt, paymentMethod)',
    schema: { type: 'array', items: { description: 'Projected job row' } },
  })
  exploreJobs(
    @Query('status') status?: string,
    @Query('serviceId') serviceId?: string,
    @Query('from') from?: string,
    @Query('limit') limit?: string,
  ) {
    return this.ops.exploreJobs({
      status,
      serviceId,
      from,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Get('jobs/export')
  @Header('Content-Type', 'text/csv')
  @ApiOperation({
    summary: 'Export jobs as CSV',
    description:
      'The same projected jobs list serialized to CSV (attachment download `jobs.csv`).',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    description: 'Job status filter',
  })
  @ApiResponse({
    status: 200,
    description: 'CSV file',
    content: { 'text/csv': { schema: { type: 'string' } } },
  })
  exportJobs(
    @Res({ passthrough: true }) res: Response,
    @Query('status') status?: string,
  ) {
    void (async () => {
      const rows = await this.ops.exploreJobs({ status });
      res.setHeader('Content-Disposition', 'attachment; filename="jobs.csv"');
      res.send(this.ops.toCsv(rows));
    })();
  }

  // ---- A08 ----
  @Get('flags')
  @ApiOperation({
    summary: 'List feature flags (kill switches)',
    description:
      'Every flag with its enabled state, description, updater and timestamps. Default flags: `requests_enabled`, `payments_enabled`, `booking_fee_enabled`, `wallet_enabled` (checked on the write paths). Turning `booking_fee_enabled` off removes the mandatory ₹149 advance from request creation; `wallet_enabled` gates top-ups and source refunds.',
  })
  @ApiResponse({
    status: 200,
    description: 'Flags',
    schema: { type: 'array', items: { description: 'Feature flag row' } },
  })
  listFlags() {
    return this.ops.listFlags();
  }

  @Get('flags/:key')
  @ApiOperation({
    summary: 'Get one feature flag',
    description:
      'Returns the flag row, or `{ key, enabled: true }` when the flag has never been set (default-on).',
  })
  @ApiParam({
    name: 'key',
    schema: { type: 'string', description: 'Flag key, e.g. requests_enabled' },
  })
  @ApiResponse({
    status: 200,
    description: 'Flag',
    schema: { description: 'Flag row or default-on stub' },
  })
  getFlag(@Param('key') key: string) {
    return this.ops.getFlag(key);
  }

  @Post('flags/:key')
  @ApiOperation({
    summary: 'Set a feature flag (upsert)',
    description:
      'Creates or updates the flag. Setting `requests_enabled`/`payments_enabled` to false immediately blocks the corresponding write paths (409).',
  })
  @ApiParam({ name: 'key', schema: { type: 'string' } })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['enabled'],
      properties: {
        enabled: { type: 'boolean' },
        description: { type: 'string' },
      },
      example: {
        enabled: false,
        description: 'Emergency kill — requests paused',
      },
    },
  })
  @ApiResponse({ status: 200, description: 'The updated flag row' })
  setFlag(
    @Param('key') key: string,
    @Body() body: { enabled?: boolean; description?: string },
    @CurrentUser() user: SessionUser,
  ) {
    return this.ops.setFlag(
      key,
      Boolean(body?.enabled),
      body?.description,
      user.id,
    );
  }

  // ---- A09 ----
  @Get('audit-logs')
  @ApiOperation({
    summary: 'Audit log (append-only)',
    description:
      'The last `limit` audit rows (session created/deleted from Better Auth hooks + admin ops), newest first. Rows are never updated or deleted by design.',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: 'integer',
    description: '1–1000, default 200',
  })
  @ApiResponse({
    status: 200,
    description: 'Audit rows',
    schema: {
      type: 'array',
      items: {
        description:
          'Audit log row (actorId, action, entityType, entityId, metadata, ipAddress, createdAt)',
      },
    },
  })
  auditLogs(@Query('limit') limit?: string) {
    return this.audit.list(Number(limit) || 200);
  }
}
