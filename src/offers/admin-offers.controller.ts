import 'reflect-metadata';
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/guards/auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/guards/roles.decorator';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { SessionUser } from '../auth/guards/request';
import { OffersService } from './offers.service';

/**
 * Admin CRUD for home offers.
 *
 * `GET` returns raw editor fields plus derived `status`, ImageKit URLs,
 * service name and CTR — enough for the dashboard to render the list without
 * an N+1. Writes validate cross-field rules against the merged row, so a
 * PATCH that turns a card into an uploaded banner still requires an image.
 */
@Controller('api/v1/admin/offers')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
@ApiTags('Admin · Offers')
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
export class AdminOffersController {
  constructor(private readonly offers: OffersService) {}

  @Get()
  @ApiOperation({
    summary: 'List every offer (drafts, scheduled, live, expired)',
  })
  @ApiResponse({
    status: 200,
    description:
      'Offers ordered by priority (highest first), then newest. Max 200.',
  })
  list() {
    return this.offers.adminList();
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get one offer for the editor' })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 200, description: 'Offer' })
  @ApiResponse({ status: 404, description: 'Offer not found' })
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.offers.adminGetOne(id);
  }

  @Post()
  @ApiOperation({ summary: 'Create an offer' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['title'],
      properties: {
        layout: {
          type: 'string',
          enum: ['image', 'composed'],
          default: 'composed',
          description:
            '`image` requires `imageKey`; `composed` renders fields natively.',
        },
        placement: { type: 'string', enum: ['home'], default: 'home' },
        title: { type: 'string', minLength: 1, maxLength: 80 },
        subtitle: {
          type: 'string',
          maxLength: 140,
          nullable: true,
        },
        badge: { type: 'string', maxLength: 24, nullable: true },
        code: {
          type: 'string',
          maxLength: 24,
          nullable: true,
          description: 'Display-only promo code (no redemption engine).',
        },
        theme: {
          type: 'string',
          enum: ['violet', 'midnight', 'mint', 'amber', 'rose'],
          default: 'violet',
        },
        imageKey: {
          type: 'string',
          nullable: true,
          description: 'ImageKit filePath from `offer_banner` presign.',
        },
        iconKey: {
          type: 'string',
          nullable: true,
          description: 'ImageKit filePath from `offer_icon` presign.',
        },
        captionVisible: { type: 'boolean', default: true },
        ctaType: {
          type: 'string',
          enum: ['none', 'service', 'wallet', 'bookings', 'external'],
          default: 'none',
        },
        ctaLabel: { type: 'string', maxLength: 24, nullable: true },
        serviceId: {
          type: 'string',
          format: 'uuid',
          nullable: true,
          description: 'Required when ctaType=service.',
        },
        ctaUrl: {
          type: 'string',
          nullable: true,
          description: 'Required (https) when ctaType=external.',
        },
        priority: { type: 'integer', minimum: 0, maximum: 999, default: 0 },
        isActive: { type: 'boolean', default: true },
        startsAt: { type: 'string', format: 'date-time' },
        endsAt: {
          type: 'string',
          format: 'date-time',
          nullable: true,
        },
      },
      example: {
        layout: 'composed',
        title: '₹50 off your first booking',
        subtitle: 'Any home service, this week only',
        badge: 'WELCOME OFFER',
        code: 'WELCOME50',
        theme: 'violet',
        ctaType: 'service',
        ctaLabel: 'Book now',
        serviceId: '9f2c…',
        priority: 10,
        isActive: true,
      },
    },
  })
  @ApiResponse({ status: 201, description: 'Created offer' })
  @ApiResponse({
    status: 400,
    description:
      'Validation failed (image required for `image`, CTA target, schedule)',
  })
  create(@CurrentUser() user: SessionUser, @Body() body: unknown) {
    return this.offers.adminCreate(body, user.id);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Update an offer (any subset of the create fields)',
    description:
      'Pass `null` to clear nullable fields. Cross-field rules run against the merged row, so switching to `image` without an `imageKey`, or leaving a `service` CTA without a `serviceId`, is rejected.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiBody({
    schema: { description: 'Partial offer — any subset of the create fields' },
  })
  @ApiResponse({ status: 200, description: 'Updated offer' })
  @ApiResponse({
    status: 400,
    description: 'Nothing to update / invalid input',
  })
  @ApiResponse({ status: 404, description: 'Offer not found' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: SessionUser,
    @Body() body: unknown,
  ) {
    return this.offers.adminUpdate(id, body, user.id);
  }

  @Delete(':id')
  @ApiOperation({
    summary: 'Delete an offer',
    description:
      'Hard delete. An `offer.deleted` audit row keeps the title and lifetime counters. ImageKit assets are not deleted.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({
    status: 200,
    description: 'Deleted',
    schema: {
      type: 'object',
      properties: { id: { type: 'string', format: 'uuid' } },
    },
  })
  @ApiResponse({ status: 404, description: 'Offer not found' })
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: SessionUser,
  ) {
    return this.offers.adminRemove(id, user.id);
  }
}
