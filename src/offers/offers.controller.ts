import 'reflect-metadata';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { OffersService } from './offers.service';

/**
 * Public offer feed for the customer app.
 *
 * Only published, in-window rows are returned. No bearer token is required —
 * the home screen renders this before (and independently of) any private call.
 * Analytics are a separate, deliberately unauthenticated counter endpoint.
 */
@Controller('api/v1/offers')
@ApiTags('Offers (public)')
export class OffersController {
  constructor(private readonly offers: OffersService) {}

  @Get()
  @ApiOperation({
    summary: 'List live home offers',
    description:
      'Published, in-window offers for a placement, ordered by `priority` (highest first) then newest. Cards with a service CTA whose service is inactive fall back to `cta.type = "none"` — the offer itself stays visible. `imageUrl`/`iconUrl` are server-built ImageKit delivery URLs; clients must not construct them.',
  })
  @ApiQuery({
    name: 'placement',
    required: false,
    enum: ['home'],
    description: 'Render surface. v1 only serves `home`.',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 10, default: 5 },
    description: 'Maximum cards to return (default 5, capped at 10).',
  })
  @ApiResponse({
    status: 200,
    description: 'Live offers',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          layout: { type: 'string', enum: ['image', 'composed'] },
          title: { type: 'string' },
          subtitle: { type: 'string', nullable: true },
          badge: { type: 'string', nullable: true },
          code: { type: 'string', nullable: true },
          theme: {
            type: 'string',
            enum: ['violet', 'midnight', 'mint', 'amber', 'rose'],
          },
          captionVisible: { type: 'boolean' },
          imageUrl: { type: 'string', nullable: true },
          iconUrl: { type: 'string', nullable: true },
          cta: {
            type: 'object',
            properties: {
              type: {
                type: 'string',
                enum: ['none', 'service', 'wallet', 'bookings', 'external'],
              },
              label: { type: 'string', nullable: true },
              serviceId: { type: 'string', nullable: true },
              url: { type: 'string', nullable: true },
            },
          },
          endsAt: {
            type: 'string',
            format: 'date-time',
            nullable: true,
          },
        },
      },
      example: [
        {
          id: '8f2c…',
          layout: 'composed',
          title: '₹50 off your first booking',
          subtitle: 'Any home service, this week only',
          badge: 'WELCOME OFFER',
          code: 'WELCOME50',
          theme: 'violet',
          captionVisible: true,
          imageUrl:
            'https://ik.imagekit.io/<id>/tr:w-1200,h-600,fo-auto,q-85/offer-banners/<admin>/a1b2.jpg',
          iconUrl: null,
          cta: {
            type: 'service',
            label: 'Book now',
            serviceId: '9f2c…',
            url: null,
          },
          endsAt: '2026-11-12T18:29:59.000Z',
        },
      ],
    },
  })
  list(@Query('placement') placement?: string, @Query('limit') limit?: string) {
    const query = this.offers.parseFeedQuery({ placement, limit });
    return this.offers.publicFeed(query.placement, query.limit);
  }

  @Post(':id/event')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Record an impression or click',
    description:
      'Atomic counter update used by the customer app. Unauthenticated and deduplicated client-side (one impression per offer per app session); treat the numbers as directional, not billing-grade.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['type'],
      properties: {
        type: { type: 'string', enum: ['impression', 'click'] },
      },
      example: { type: 'impression' },
    },
  })
  @ApiResponse({ status: 204, description: 'Counter incremented' })
  @ApiResponse({
    status: 400,
    description: 'Unknown event type or malformed id',
  })
  @ApiResponse({ status: 404, description: 'Offer not found' })
  async event(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<void> {
    const { type } = this.offers.parseEvent(body);
    await this.offers.recordEvent(id, type);
  }
}
