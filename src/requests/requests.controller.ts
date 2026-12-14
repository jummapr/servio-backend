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
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { SessionUser } from '../auth/guards/request';
import { RequestsService } from './requests.service';
import type { CreateRequestInput } from './requests.service';

/**
 * R03–R05 — the customer request API (docs/05 §3).
 *
 * POST /api/v1/requests  → create (searching)
 * GET  /api/v1/requests  → history (status filter + pagination)
 * GET  /api/v1/requests/:id → detail + offers
 * PATCH /api/v1/requests/:id → cancel (pre-match) with optional reason
 */
@Controller('api/v1/requests')
@UseGuards(AuthGuard)
@ApiTags('Requests (customer)')
@ApiBearerAuth()
@ApiResponse({
  status: 401,
  description: 'Not authenticated — 401',
  schema: {
    example: { error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } },
  },
})
export class RequestsController {
  constructor(private readonly requests: RequestsService) {}

  @Post()
  @ApiOperation({
    summary: 'Create a service request (starts matching)',
    description:
      'Requires a **paid ₹149 booking advance** (`bookingPaymentId` from `POST /api/v1/bookings/payment/online`) while `booking_fee_enabled` is on; the advance is claimed atomically with the insert. Inserts the request in `searching` with a 30-min TTL and a 5 km start radius, then fires the candidate broadcast as a background saga (the customer’s 201 never waits on matching). Wizard answers are validated against the service’s `service_questions` (answers required for `required` questions; `select` answers must be one of the options). Coordinates come from `lat/lng` (as a pair) or a saved `addressId`. Respects the `requests_enabled` feature flag (409 when off).',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['serviceId', 'title'],
      properties: {
        serviceId: { type: 'string', format: 'uuid' },
        bookingPaymentId: {
          type: 'string',
          format: 'uuid',
          description:
            'Paid booking advance id (mandatory while booking_fee_enabled is on). Its ₹149 is deducted from the final quote.',
        },
        title: {
          type: 'string',
          minLength: 1,
          maxLength: 120,
          example: 'Bathroom tap leaking',
        },
        description: { type: 'string', maxLength: 2000, nullable: true },
        photos: {
          type: 'array',
          maxItems: 10,
          items: { type: 'string' },
          description: 'S3 object keys (from POST /uploads/presign)',
        },
        answers: {
          type: 'object',
          additionalProperties: { type: 'string', maxLength: 1000 },
          description: 'Wizard answers keyed by question id (max 200 keys)',
        },
        addressId: {
          type: 'string',
          format: 'uuid',
          description: 'Use a saved address; lat/lng ignored when provided',
        },
        workerId: {
          type: 'string',
          format: 'uuid',
          description:
            'Direct booking — offer this request to exactly this pro. They must be active, KYC-approved and offer the service; the request is not broadcast or radius-expanded.',
        },
        lat: {
          type: 'number',
          minimum: -90,
          maximum: 90,
          description:
            'Must be provided as a pair with lng when addressId is absent',
        },
        lng: { type: 'number', minimum: -180, maximum: 180 },
      },
      example: {
        serviceId: '9f2c…',
        title: 'Bathroom tap leaking',
        description: 'Kitchen tap drips continuously',
        answers: { 'q1…': 'single' },
        lat: 12.9716,
        lng: 77.5946,
      },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Created request (with offers array)',
    schema: { description: 'Request row + `offers` (empty on create)' },
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid wizard answers, missing coords, invalid service',
  })
  @ApiResponse({
    status: 409,
    description:
      'Feature flag `requests_enabled` is off (temporarily disabled by operations)',
  })
  create(@CurrentUser() user: SessionUser, @Body() body: CreateRequestInput) {
    return this.requests.create(user.id, body);
  }

  @Get()
  @ApiOperation({
    summary: 'My request history (status filter + pagination)',
    description:
      'Paginated customer history. `status` filter among `searching | accepted | expired | cancelled`. Response follows the documented `{ data[], pagination }` shape.',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['searching', 'accepted', 'expired', 'cancelled'],
  })
  @ApiQuery({ name: 'page', required: false, type: 'integer', default: 1 })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: 'integer',
    default: 20,
    maximum: 100,
    description: 'Clamped to 1–100',
  })
  @ApiResponse({
    status: 200,
    description: 'Paginated requests',
    schema: {
      type: 'object',
      properties: {
        data: { type: 'array', items: { description: 'Request row' } },
        pagination: {
          type: 'object',
          properties: {
            page: { type: 'integer' },
            limit: { type: 'integer' },
            total: { type: 'integer' },
            totalPages: { type: 'integer' },
            hasNext: { type: 'boolean' },
          },
        },
      },
    },
  })
  @ApiResponse({ status: 400, description: 'Unknown status filter' })
  list(
    @CurrentUser() user: SessionUser,
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const p = page ? Number(page) : 1;
    const l = limit ? Number(limit) : 20;
    return this.requests.listForCustomer(user.id, {
      status,
      page: Number.isFinite(p) ? p : 1,
      limit: Number.isFinite(l) ? Math.min(Math.max(l, 1), 100) : 20,
    });
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get one of my requests (with the offers broadcast)',
    description:
      'The full request row plus every `request_worker_offers` row for it (statuses: sent/seen/accepted/declined/withdrawn/taken_by_other). Owner-only — other users get 404.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({
    status: 200,
    description: 'Request + offers',
    schema: { description: 'Request row + `offers` array' },
  })
  @ApiResponse({ status: 404, description: 'Request not found (or not yours)' })
  get(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.requests.get(id, user.id);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Cancel a request (pre-match)',
    description:
      'Cancels while `searching` with an optional reason (max 40 chars). Because no worker has taken the request yet, the ₹149 advance is released back to `paid` and can be reused. 409 once the request has been accepted/expired/cancelled.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiBody({
    schema: {
      type: 'object',
      properties: { reason: { type: 'string', maxLength: 40 } },
      example: { reason: 'Found someone else' },
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Cancelled',
    schema: { example: { id: 'req…', status: 'cancelled' } },
  })
  @ApiResponse({
    status: 409,
    description: 'Cannot cancel a request in status "…"',
  })
  cancel(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { reason?: string },
  ) {
    const reason =
      typeof body?.reason === 'string' && body.reason.length > 0
        ? body.reason.slice(0, 40)
        : undefined;
    return this.requests.cancel(id, user.id, reason);
  }
}
