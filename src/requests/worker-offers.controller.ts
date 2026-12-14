import 'reflect-metadata';
import {
  Body,
  Controller,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/guards/auth.guard';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { SessionUser } from '../auth/guards/request';
import { OffersService } from './offers.service';

/**
 * R09 — worker accept/decline.
 * POST /api/v1/worker/offers/:offerId/accept | /decline
 */
@Controller('api/v1/worker/offers')
@UseGuards(AuthGuard)
@ApiTags('Worker')
@ApiBearerAuth()
@ApiResponse({
  status: 401,
  description: 'Not authenticated — 401',
  schema: {
    example: { error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } },
  },
})
export class WorkerOffersController {
  constructor(private readonly offers: OffersService) {}

  @Post(':offerId/accept')
  @ApiOperation({
    summary: 'Accept an offer — win the job (atomic single-winner)',
    description:
      'Claim the request. Concurrency-safe via a `FOR UPDATE` row lock on the request: the first worker to accept wins; everyone else’s offer flips to `taken_by_other` and returns 409. Creating a job (`quote_pending`) is part of the accept. Blocked (409) while the worker has pending commission dues (anti-bypass) or when the request is no longer `searching`.',
  })
  @ApiParam({ name: 'offerId', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({
    status: 200,
    description: 'Accepted — job created',
    schema: {
      type: 'object',
      properties: {
        requestId: { type: 'string' },
        offerId: { type: 'string' },
        workerId: { type: 'string' },
        jobId: { type: 'string', description: 'New job in `quote_pending`' },
        accepted: { type: 'boolean', example: true },
      },
    },
  })
  @ApiResponse({
    status: 404,
    description: 'Offer not found (or not addressed to you)',
  })
  @ApiResponse({
    status: 409,
    description:
      'Request taken by another worker OR pending commission dues block the accept',
  })
  accept(
    @CurrentUser() user: SessionUser,
    @Param('offerId', ParseUUIDPipe) offerId: string,
  ) {
    return this.offers.accept(offerId, user.id);
  }

  @Post(':offerId/decline')
  @ApiOperation({
    summary: 'Decline an offer (stays in your inbox as `declined`)',
  })
  @ApiParam({ name: 'offerId', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({
    status: 200,
    description: 'Declined',
    schema: { example: { id: 'ofr…', status: 'declined' } },
  })
  @ApiResponse({
    status: 404,
    description: 'Offer not found (or not addressed to you)',
  })
  @ApiResponse({
    status: 409,
    description: 'Offer is already in another state',
  })
  decline(
    @CurrentUser() user: SessionUser,
    @Param('offerId', ParseUUIDPipe) offerId: string,
  ) {
    return this.offers.decline(offerId, user.id);
  }
}
