import 'reflect-metadata';
import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import {
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { ValidationError } from '../common/errors';
import { PublicWorkersService } from './public-workers.service';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * The customer-facing pro directory.
 *
 * Public on purpose: it exposes only approved, active workers and their public
 * profile (name, city, avatar, rating, trades, finished-job photos) — the same
 * information a customer needs before booking. No auth token is required, which
 * keeps the home strip usable while the session is still restoring.
 */
@Controller('api/v1/workers')
@ApiTags('Workers (public)')
export class PublicWorkersController {
  constructor(private readonly workers: PublicWorkersService) {}

  @Get()
  @ApiOperation({
    summary: 'Top-rated verified pros',
    description:
      'Active, KYC-approved workers sorted by rating (then review count, completed jobs and distance). Optional `serviceId` narrows the directory to pros who offer that service; `lat`/`lng` add a distance and restrict results to `radiusKm`. Pass coordinates as a pair. Public — no bearer token needed.',
  })
  @ApiQuery({
    name: 'serviceId',
    required: false,
    description: 'Only workers with an active skill for this service',
  })
  @ApiQuery({ name: 'lat', required: false, description: 'Customer latitude' })
  @ApiQuery({ name: 'lng', required: false, description: 'Customer longitude' })
  @ApiQuery({
    name: 'radiusKm',
    required: false,
    description: 'Search radius in km (1–50, default 25). Requires lat/lng.',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    description: 'Maximum cards (1–50, default 20)',
  })
  @ApiResponse({
    status: 200,
    description: 'Worker cards, best rated first',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          fullName: { type: 'string', nullable: true },
          city: { type: 'string', nullable: true },
          avatarUrl: { type: 'string', nullable: true },
          ratingAvg: { type: 'number' },
          ratingCount: { type: 'integer' },
          jobsCompleted: { type: 'integer' },
          joinedAt: { type: 'string', format: 'date-time' },
          isOnline: { type: 'boolean' },
          distanceM: { type: 'integer', nullable: true },
          yearsExperience: { type: 'integer' },
          services: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', format: 'uuid' },
                name: { type: 'string' },
                slug: { type: 'string' },
                yearsExperience: { type: 'integer' },
              },
            },
          },
        },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid serviceId, limit or coordinates',
  })
  list(
    @Query('serviceId') serviceId?: string,
    @Query('lat') lat?: string,
    @Query('lng') lng?: string,
    @Query('radiusKm') radiusKm?: string,
    @Query('limit') limit?: string,
  ) {
    if (serviceId && !UUID_RE.test(serviceId)) {
      throw new ValidationError('Invalid serviceId', [
        { field: 'serviceId', message: 'must be a UUID' },
      ]);
    }
    const point = parsePoint(lat, lng);
    return this.workers.list({
      serviceId: serviceId || undefined,
      lat: point?.lat,
      lng: point?.lng,
      radiusKm: parseNumber(radiusKm, 'radiusKm', 1, 50),
      limit: parseNumber(limit, 'limit', 1, 50),
    });
  }

  @Get(':id')
  @ApiOperation({
    summary: 'One pro’s public profile',
    description:
      'Active, KYC-approved worker with their trades, latest reviews and photos from completed jobs. Optional `lat`/`lng` add a distance. 404 when the worker is unknown, suspended or not KYC-approved.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiQuery({ name: 'lat', required: false, description: 'Customer latitude' })
  @ApiQuery({ name: 'lng', required: false, description: 'Customer longitude' })
  @ApiResponse({ status: 200, description: 'Public worker profile' })
  @ApiResponse({ status: 404, description: 'Worker not found' })
  get(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('lat') lat?: string,
    @Query('lng') lng?: string,
  ) {
    const point = parsePoint(lat, lng);
    return this.workers.get(id, { lat: point?.lat, lng: point?.lng });
  }
}

function parseNumber(
  value: string | undefined,
  field: string,
  min: number,
  max: number,
): number | undefined {
  if (value === undefined || value === '') return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new ValidationError(`Invalid ${field}`, [
      { field, message: `must be a number between ${min} and ${max}` },
    ]);
  }
  return parsed;
}

function parsePoint(
  lat?: string,
  lng?: string,
): { lat: number; lng: number } | undefined {
  if (lat === undefined && lng === undefined) return undefined;
  if (lat === undefined || lng === undefined) {
    throw new ValidationError('lat and lng must be provided together', [
      {
        field: lat === undefined ? 'lat' : 'lng',
        message: 'required as a pair',
      },
    ]);
  }
  return {
    lat: parseNumber(lat, 'lat', -90, 90)!,
    lng: parseNumber(lng, 'lng', -180, 180)!,
  };
}
