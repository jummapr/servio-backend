import 'reflect-metadata';
import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CatalogService } from './catalog.service';

/**
 * R01 — public catalog reads (customer/worker apps).
 * `GET /api/v1/services` → only active services.
 * `GET /api/v1/services/:id` → service + wizard questions (form contract, R02).
 */
@Controller('api/v1/services')
@ApiTags('Catalog (public)')
@ApiResponse({
  status: 500,
  description: 'Internal error — 500 {error:{code:"INTERNAL"}}',
})
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  @ApiOperation({
    summary: 'List active services',
    description:
      'Public catalog — only `is_active` services, ordered by name. Used by the customer/worker apps’ home screen. The list is re-seeded idempotently at boot (10 categories).',
  })
  @ApiResponse({
    status: 200,
    description: 'Active services',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string', example: 'Plumbing' },
          slug: { type: 'string', example: 'plumbing' },
          iconUrl: { type: 'string', nullable: true },
          description: { type: 'string', nullable: true },
          category: { type: 'string', example: 'home-services' },
          commissionPct: { type: 'number', example: 10 },
          isActive: { type: 'boolean' },
        },
        example: {
          id: '9f2c…',
          name: 'Plumbing',
          slug: 'plumbing',
          description: 'Taps, pipes, leaks, bathroom fittings',
          commissionPct: 10,
          isActive: true,
        },
      },
    },
  })
  list() {
    return this.catalog.listActive();
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get a service + wizard questions',
    description:
      'Returns the active service plus its `service_questions` (the dynamic form render contract customers fill when creating a request).',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({
    status: 200,
    description: 'Service + questions',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        slug: { type: 'string' },
        questions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', format: 'uuid' },
              question: { type: 'string' },
              inputType: {
                type: 'string',
                enum: ['text', 'select', 'number', 'photo'],
              },
              options: { type: 'array', items: { type: 'string' } },
              required: { type: 'boolean' },
              sortOrder: { type: 'integer' },
            },
          },
        },
      },
      example: {
        id: 'sl2f…',
        name: 'AC Repair',
        slug: 'ac-repair',
        questions: [
          {
            id: 'q1…',
            question: 'AC brand?',
            inputType: 'select',
            options: ['Voltas', 'Daikin', 'LG'],
            required: true,
            sortOrder: 0,
          },
        ],
      },
    },
  })
  @ApiResponse({
    status: 404,
    description: 'Service not found',
    schema: {
      example: { error: { code: 'NOT_FOUND', message: 'Service not found' } },
    },
  })
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.catalog.getDetail(id);
  }
}
