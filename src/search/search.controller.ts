import 'reflect-metadata';
import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ValidationError } from '../common/errors';
import {
  normalizeSearchQuery,
  SEARCH_MAX_QUERY_LENGTH,
} from '../common/search-text';
import { SearchService } from './search.service';

/**
 * Public marketplace search.
 *
 * Two reads share the same matcher: a lightweight suggestions payload while the
 * customer types, and a paginated results payload once they submit. Both are
 * public because the catalog and the public pro directory are public.
 */
@Controller('api/v1/search')
@ApiTags('Search (public)')
@ApiResponse({
  status: 500,
  description: 'Internal error — 500 {error:{code:"INTERNAL"}}',
})
export class SearchController {
  constructor(private readonly search: SearchService) {}

  @Get('suggestions')
  @ApiOperation({
    summary: 'Search suggestions',
    description:
      'Matching services plus the five best matching verified pros for a query. Workers are ranked by rating, reviews and completed jobs; `lat`/`lng` add a distance and restrict them to `radiusKm`.',
  })
  @ApiQuery({
    name: 'q',
    required: true,
    description: 'Search text (1–80 chars)',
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
    description: 'Worker suggestions (1–5, default 5)',
  })
  @ApiResponse({ status: 200, description: 'Services + top matching workers' })
  @ApiResponse({ status: 400, description: 'Invalid query or coordinates' })
  suggestions(
    @Query('q') q?: string,
    @Query('lat') lat?: string,
    @Query('lng') lng?: string,
    @Query('radiusKm') radiusKm?: string,
    @Query('limit') limit?: string,
  ) {
    const query = parseQuery(q);
    const point = parsePoint(lat, lng);
    return this.search.suggestions(query, {
      lat: point?.lat,
      lng: point?.lng,
      radiusKm: parseInteger(radiusKm, 'radiusKm', 1, 50),
      limit: parseInteger(limit, 'limit', 1, 5),
    });
  }

  @Get('results')
  @ApiOperation({
    summary: 'Paginated search results',
    description:
      'The matching service (best match first) and a page of verified pros who offer it or whose name/city matches. Results are sorted by rating, reviews, completed jobs and distance.',
  })
  @ApiQuery({
    name: 'q',
    required: true,
    description: 'Search text (1–80 chars)',
  })
  @ApiQuery({ name: 'page', required: false, description: 'Page (default 1)' })
  @ApiQuery({
    name: 'limit',
    required: false,
    description: 'Page size (1–50, default 8)',
  })
  @ApiQuery({ name: 'lat', required: false, description: 'Customer latitude' })
  @ApiQuery({ name: 'lng', required: false, description: 'Customer longitude' })
  @ApiQuery({
    name: 'radiusKm',
    required: false,
    description: 'Search radius in km (1–50, default 25). Requires lat/lng.',
  })
  @ApiResponse({ status: 200, description: 'Service + paginated workers' })
  @ApiResponse({ status: 400, description: 'Invalid query or coordinates' })
  results(
    @Query('q') q?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('lat') lat?: string,
    @Query('lng') lng?: string,
    @Query('radiusKm') radiusKm?: string,
  ) {
    const query = parseQuery(q);
    const point = parsePoint(lat, lng);
    return this.search.results(query, {
      page: parseInteger(page, 'page', 1, 1000),
      limit: parseInteger(limit, 'limit', 1, 50),
      lat: point?.lat,
      lng: point?.lng,
      radiusKm: parseInteger(radiusKm, 'radiusKm', 1, 50),
    });
  }
}

function parseQuery(value: string | undefined): string {
  if (value === undefined || value.trim() === '') {
    throw new ValidationError('Search query is required', [
      { field: 'q', message: 'required' },
    ]);
  }
  if (value.trim().length > SEARCH_MAX_QUERY_LENGTH) {
    throw new ValidationError('Search query is too long', [
      {
        field: 'q',
        message: `must be at most ${SEARCH_MAX_QUERY_LENGTH} characters`,
      },
    ]);
  }
  return normalizeSearchQuery(value);
}

function parseInteger(
  value: string | undefined,
  field: string,
  min: number,
  max: number,
): number | undefined {
  if (value === undefined || value === '') return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new ValidationError(`Invalid ${field}`, [
      { field, message: `must be an integer between ${min} and ${max}` },
    ]);
  }
  return parsed;
}

function parseDecimal(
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
    lat: parseDecimal(lat, 'lat', -90, 90)!,
    lng: parseDecimal(lng, 'lng', -180, 180)!,
  };
}
