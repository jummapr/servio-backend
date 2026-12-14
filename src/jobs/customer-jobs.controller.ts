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
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { SessionUser } from '../auth/guards/request';
import { JobsService } from './jobs.service';

/**
 * J03/J04/J07/J08/J09 — customer side of the job lifecycle (docs/05 §3).
 */
@Controller('api/v1/jobs')
@UseGuards(AuthGuard)
@ApiTags('Jobs (customer)')
@ApiBearerAuth()
@ApiResponse({
  status: 401,
  description: 'Not authenticated — 401',
  schema: {
    example: { error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } },
  },
})
export class CustomerJobsController {
  constructor(private readonly jobs: JobsService) {}

  @Get()
  @ApiOperation({
    summary: 'My job history (customer)',
    description:
      'Jobs where I am the customer, newest first, optional status filter. Max 100 rows.',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    description:
      'Job status filter (quote_pending, quote_submitted, quote_approved, start_pending, in_progress, completion_pending, completed, cancelled, cancelled_after_start, disputed)',
  })
  @ApiResponse({
    status: 200,
    description: 'Jobs',
    schema: { type: 'array', items: { description: 'Job row' } },
  })
  history(@CurrentUser() user: SessionUser, @Query('status') status?: string) {
    return this.jobs.listForCustomer(user.id, status);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get a job (full state + timeline + evidence + rating)',
    description:
      'Job row + `timeline` (`job_status_events`, immutable), `evidence` (photos/notes), and `rating` (your rating, null until rated). Accessible to the customer and the assigned worker.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({
    status: 200,
    description: 'Job + timeline + evidence + rating',
    schema: { description: 'Job row with timeline/evidence/rating' },
  })
  @ApiResponse({
    status: 404,
    description: 'Job not found (or not a participant)',
  })
  get(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.jobs.get(id, user.id);
  }

  /** J03 — approve the worker's quote. */
  @Post(':id/quote/approve')
  @ApiOperation({
    summary: 'Approve the worker’s quote',
    description:
      'Moves the job `quote_submitted → quote_approved`; the worker is notified and can be handed the start OTP. Only valid from `quote_submitted`.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({
    status: 200,
    description: 'Approved — updated job',
    schema: { description: 'Job row (status=quote_approved)' },
  })
  @ApiResponse({
    status: 409,
    description: 'State machine rejects the transition',
  })
  approveQuote(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.jobs.decideQuote(id, user.id, 'approve');
  }

  /** J03 — reject the quote (request goes back to searching). */
  @Post(':id/quote/reject')
  @ApiOperation({
    summary: 'Reject the quote (job cancelled, request back to searching)',
    description:
      'Cancels the job, returns the request to `searching`, frees the worker’s offer (`declined` so they are not re-offered), and re-broadcasts to other candidates in the background.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiBody({
    schema: {
      type: 'object',
      properties: { reason: { type: 'string' } },
      example: { reason: 'Too expensive' },
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Rejected',
    schema: { example: { id: 'job…', status: 'cancelled' } },
  })
  @ApiResponse({
    status: 409,
    description: 'State machine rejects the transition',
  })
  rejectQuote(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { reason?: string },
  ) {
    return this.jobs.decideQuote(
      id,
      user.id,
      'reject',
      typeof body?.reason === 'string' && body.reason ? body.reason : undefined,
    );
  }

  /** J04 — reveal the start OTP (also generates it on first call). */
  @Post(':id/start-otp/reveal')
  @ApiOperation({
    summary: 'Reveal the start OTP (customer shares it with the worker)',
    description:
      'Generates the 6-digit start OTP on first call (`quote_approved → start_pending`, 5-min TTL, stored hashed + AES-GCM at rest) and returns it. Re-calling while `start_pending` reveals the same code until it expires, then regenerates. The worker enters it via POST /api/v1/worker/jobs/:id/start-otp/verify.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({
    status: 200,
    description: 'The OTP (plain — share with the worker) + expiry',
    schema: {
      type: 'object',
      properties: {
        otp: { type: 'string', example: '482913' },
        expiresInSeconds: { type: 'integer', example: 300 },
      },
    },
  })
  @ApiResponse({
    status: 409,
    description: 'Cannot reveal a start OTP in status "…"',
  })
  revealStartOtp(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.jobs.revealStartOtp(id, user.id);
  }

  /** J05 — reveal the completion OTP (customer shows it to the worker). */
  @Post(':id/complete-otp/reveal')
  @ApiOperation({
    summary: 'Reveal the completion OTP (after the worker marked done)',
    description:
      'Returns the completion OTP generated by POST /api/v1/worker/jobs/:id/done. Only valid in `completion_pending`; expires after 5 min (ask the worker to mark done again to regenerate).',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({
    status: 200,
    description: 'The OTP + expiry',
    schema: {
      type: 'object',
      properties: {
        otp: { type: 'string' },
        expiresInSeconds: { type: 'integer' },
      },
    },
  })
  @ApiResponse({
    status: 409,
    description: 'Not in completion_pending, or the OTP expired',
  })
  revealCompleteOtp(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.jobs.revealCompleteOtp(id, user.id);
  }

  /** J07 — customer cancels before the job starts. */
  @Post(':id/cancel')
  @ApiOperation({
    summary: 'Cancel a job before it starts',
    description:
      'Cancels any pre-start job (`quote_pending` → `cancelled`, reason recorded). The ₹149 advance is released back to `paid` and can be reused because the worker has not verified the start OTP. Cancels after the job started are admin-only (POST /api/v1/admin/jobs/:id/action) and forfeit the advance.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiBody({
    schema: {
      type: 'object',
      properties: { reason: { type: 'string' } },
      example: { reason: 'Changed my mind' },
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Cancelled',
    schema: { example: { id: 'job…', status: 'cancelled' } },
  })
  @ApiResponse({
    status: 409,
    description: 'Cannot cancel after start in status "…"',
  })
  cancel(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { reason?: string },
  ) {
    return this.jobs.cancelByCustomer(
      id,
      user.id,
      typeof body?.reason === 'string' && body.reason ? body.reason : undefined,
    );
  }

  /** J08 — rate the worker after completion. */
  @Post(':id/rating')
  @ApiOperation({
    summary: 'Rate the worker (once per job, only when completed)',
    description:
      'Stars 1–5 + optional tags + comment. Recalculates the worker’s `rating_avg`/`rating_count`. A job can be rated exactly once (409 after).',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['stars'],
      properties: {
        stars: { type: 'integer', minimum: 1, maximum: 5 },
        tags: {
          type: 'array',
          maxItems: 10,
          items: { type: 'string', maxLength: 40 },
          example: ['punctual', 'neat'],
        },
        comment: { type: 'string', maxLength: 2000, nullable: true },
      },
      example: { stars: 5, tags: ['punctual', 'neat'], comment: 'Great work!' },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Rated',
    schema: { example: { id: 'job…', rated: true, stars: 5 } },
  })
  @ApiResponse({
    status: 409,
    description: 'Only completed jobs can be rated / already rated',
  })
  rate(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.jobs.rate(id, user.id, body);
  }

  /** J09 — add evidence (photos/notes) as the customer. */
  @Post(':id/evidence')
  @ApiOperation({
    summary: 'Add job evidence (photo key or note)',
    description:
      'Both parties can add evidence while the job is `in_progress` or `completed`. `kind=photo` requires `objectKey` (presigned key); `kind=note` requires `note`. Shown in the job detail / admin deep view.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['kind'],
      properties: {
        kind: { type: 'string', enum: ['photo', 'note'] },
        objectKey: { type: 'string', description: 'Required when kind=photo' },
        note: {
          type: 'string',
          maxLength: 2000,
          description: 'Required when kind=note',
        },
      },
      examples: {
        photo: {
          value: { kind: 'photo', objectKey: 'job-evidence/<userId>/x1.jpg' },
        },
        note: {
          value: {
            kind: 'note',
            note: 'Customer changed the plan — done in 2h.',
          },
        },
      },
    },
  })
  @ApiResponse({ status: 201, description: 'The created evidence row' })
  @ApiResponse({
    status: 400,
    description: 'photo requires objectKey / note requires note',
  })
  @ApiResponse({
    status: 409,
    description: 'Evidence only in-progress or completed',
  })
  addEvidence(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.jobs.addEvidence(id, user.id, body);
  }
}
