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
import { CatalogService, ServiceQuestionsService } from './catalog.service';
import type { CreateServiceInput } from './catalog.service';

/**
 * R01/R02 — admin catalog endpoints (Phase 7 A05 grows from here).
 * Admin role only; mounted under /api/v1/admin/services.
 */
@Controller('api/v1/admin/services')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
@ApiTags('Admin · Catalog')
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
export class AdminCatalogController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly questions: ServiceQuestionsService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'List services (all, including inactive by default)',
  })
  @ApiQuery({
    name: 'all',
    required: false,
    description: '`all=0` → active only; default shows everything',
  })
  @ApiResponse({
    status: 200,
    description: 'Services',
    schema: {
      type: 'array',
      items: { description: 'Service row (see GET /api/v1/services)' },
    },
  })
  list(@Query('all') all?: string) {
    // ?all=1 includes inactive services; default (absent) shows everything too
    return this.catalog.adminList(all !== '0');
  }

  @Post()
  @ApiOperation({ summary: 'Create a service (category)' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['name', 'slug'],
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 80 },
        slug: {
          type: 'string',
          pattern: '^[a-z0-9-]+$',
          description: 'Lowercase kebab-case, unique',
        },
        description: { type: 'string', maxLength: 2000, nullable: true },
        iconUrl: { type: 'string', maxLength: 500, nullable: true },
        category: { type: 'string', maxLength: 40, default: 'home-services' },
        commissionPct: {
          type: 'number',
          minimum: 0,
          maximum: 100,
          default: 10,
        },
        isActive: { type: 'boolean', default: true },
      },
      example: {
        name: 'WiFi Setup',
        slug: 'wifi-setup',
        description: 'Router and network setup',
        commissionPct: 10,
        isActive: true,
      },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Created service',
    schema: { description: 'Service row (see $GET /api/v1/services)' },
  })
  @ApiResponse({ status: 409, description: 'Slug already in use' })
  create(@Body() body: CreateServiceInput) {
    return this.catalog.adminCreate(body);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Update a service (any subset of the create fields)',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiBody({
    schema: {
      description: 'Partial service — any subset of the create fields',
    },
  })
  @ApiResponse({ status: 200, description: 'Updated service' })
  @ApiResponse({ status: 400, description: 'Nothing to update' })
  @ApiResponse({
    status: 409,
    description: 'Slug already in use by another service',
  })
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.catalog.adminUpdate(id, body);
  }

  /** R01 — idempotent reseed of the 10 categories (upsert by slug). */
  @Post('seed')
  @ApiOperation({
    summary: 'Re-seed the default 10 categories',
    description:
      'Idempotent upsert by slug — never duplicates. Returns the number of rows upserted.',
  })
  @ApiResponse({
    status: 201,
    description: 'Seeded',
    schema: {
      type: 'object',
      properties: { seeded: { type: 'integer' } },
      example: { seeded: 10 },
    },
  })
  seed() {
    const inserted = this.catalog.seed();
    return { seeded: inserted };
  }

  // --- Wizard questions (R02) ---

  @Get(':serviceId/questions')
  @ApiOperation({ summary: 'List a service’s wizard questions' })
  @ApiParam({ name: 'serviceId', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({
    status: 200,
    description: 'Questions for the service',
    schema: {
      type: 'array',
      items: { description: 'Question row (see the public detail contract)' },
    },
  })
  listQuestions(@Param('serviceId', ParseUUIDPipe) serviceId: string) {
    return this.questions.list(serviceId);
  }

  @Post(':serviceId/questions')
  @ApiOperation({ summary: 'Create a wizard question' })
  @ApiParam({ name: 'serviceId', schema: { type: 'string', format: 'uuid' } })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['question', 'inputType'],
      properties: {
        question: { type: 'string', minLength: 1, maxLength: 500 },
        inputType: {
          type: 'string',
          enum: ['text', 'select', 'number', 'photo'],
          default: 'text',
        },
        options: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 50,
          description: 'Required when inputType=select',
        },
        required: { type: 'boolean', default: false },
        sortOrder: { type: 'integer', minimum: 0, maximum: 999, default: 0 },
      },
      example: {
        question: 'How many taps?',
        inputType: 'number',
        required: true,
        sortOrder: 1,
      },
    },
  })
  @ApiResponse({ status: 201, description: 'Created question' })
  @ApiResponse({ status: 400, description: 'select questions require options' })
  createQuestion(
    @Param('serviceId', ParseUUIDPipe) serviceId: string,
    @Body() body: unknown,
  ) {
    return this.questions.create(serviceId, body);
  }

  @Patch(':serviceId/questions/:questionId')
  @ApiOperation({ summary: 'Update a wizard question' })
  @ApiParam({ name: 'serviceId', schema: { type: 'string', format: 'uuid' } })
  @ApiParam({ name: 'questionId', schema: { type: 'string', format: 'uuid' } })
  @ApiBody({
    schema: {
      description: 'Partial question — any subset of the create fields',
    },
  })
  @ApiResponse({ status: 200, description: 'Updated question' })
  @ApiResponse({ status: 404, description: 'Question not found' })
  updateQuestion(
    @Param('serviceId', ParseUUIDPipe) serviceId: string,
    @Param('questionId', ParseUUIDPipe) questionId: string,
    @Body() body: unknown,
  ) {
    return this.questions.update(serviceId, questionId, body);
  }

  @Delete(':serviceId/questions/:questionId')
  @ApiOperation({ summary: 'Delete a wizard question' })
  @ApiParam({ name: 'serviceId', schema: { type: 'string', format: 'uuid' } })
  @ApiParam({ name: 'questionId', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 200, description: 'Deleted' })
  @ApiResponse({ status: 404, description: 'Question not found' })
  removeQuestion(
    @Param('serviceId', ParseUUIDPipe) serviceId: string,
    @Param('questionId', ParseUUIDPipe) questionId: string,
  ) {
    return this.questions.remove(serviceId, questionId);
  }
}
