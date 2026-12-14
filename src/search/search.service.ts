import 'reflect-metadata';
import { Injectable } from '@nestjs/common';
import { CatalogService } from '../catalog/catalog.service';
import { normalizeSearchQuery } from '../common/search-text';
import {
  PublicWorkersService,
  type PublicWorker,
} from '../workers/public-workers.service';

const DEFAULT_RADIUS_KM = 25;
const MAX_RADIUS_KM = 50;
const SUGGESTION_SERVICE_LIMIT = 3;
const SUGGESTION_WORKER_LIMIT = 5;
const RESULT_SERVICE_LIMIT = 20;

/** The catalog row returned by `CatalogService.searchActive`. */
type CatalogServiceRow = Awaited<
  ReturnType<CatalogService['searchActive']>
>[number];

export interface SearchOptions {
  lat?: number;
  lng?: number;
  radiusKm?: number;
}

export interface SearchSuggestionsOptions extends SearchOptions {
  limit?: number;
}

export interface SearchResultsOptions extends SearchOptions {
  page?: number;
  limit?: number;
}

export interface SearchSuggestionsResult {
  query: string;
  services: CatalogServiceRow[];
  workers: PublicWorker[];
  workerCount: number;
  near: boolean;
  radiusKm: number;
}

export interface SearchResultsResult {
  query: string;
  service: CatalogServiceRow | null;
  services: CatalogServiceRow[];
  data: PublicWorker[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNext: boolean;
  };
  near: boolean;
  radiusKm: number;
}

/**
 * Marketplace search.
 *
 * The catalog supplies matching services; the public directory supplies the
 * pros who offer them (and pros whose name/city matches the same words). The
 * two queries stay in their own modules so search never owns a second copy of
 * catalog or worker visibility rules.
 */
@Injectable()
export class SearchService {
  constructor(
    private readonly catalog: CatalogService,
    private readonly workers: PublicWorkersService,
  ) {}

  /** Type-ahead payload: a few services plus the five best matching pros. */
  async suggestions(
    query: string,
    options: SearchSuggestionsOptions = {},
  ): Promise<SearchSuggestionsResult> {
    const normalized = normalizeSearchQuery(query);
    const services = await this.catalog.searchActive(
      normalized,
      RESULT_SERVICE_LIMIT,
    );
    const workers = await this.workers.search({
      query: normalized,
      serviceIds: services.map((service) => service.id),
      page: 1,
      limit: clamp(
        options.limit ?? SUGGESTION_WORKER_LIMIT,
        1,
        SUGGESTION_WORKER_LIMIT,
      ),
      lat: options.lat,
      lng: options.lng,
      radiusKm: options.radiusKm,
    });

    return {
      query: normalized,
      services: services.slice(0, SUGGESTION_SERVICE_LIMIT),
      workers: workers.data,
      workerCount: workers.total,
      near: options.lat !== undefined && options.lng !== undefined,
      radiusKm: clamp(options.radiusKm ?? DEFAULT_RADIUS_KM, 1, MAX_RADIUS_KM),
    };
  }

  /** The paginated results page for a submitted query. */
  async results(
    query: string,
    options: SearchResultsOptions = {},
  ): Promise<SearchResultsResult> {
    const normalized = normalizeSearchQuery(query);
    const services = await this.catalog.searchActive(
      normalized,
      RESULT_SERVICE_LIMIT,
    );
    const page = Math.max(1, Math.floor(options.page ?? 1));
    const limit = clamp(options.limit ?? 8, 1, 50);
    const workers = await this.workers.search({
      query: normalized,
      serviceIds: services.map((service) => service.id),
      page,
      limit,
      lat: options.lat,
      lng: options.lng,
      radiusKm: options.radiusKm,
    });
    const totalPages =
      workers.total === 0 ? 0 : Math.ceil(workers.total / limit);

    return {
      query: normalized,
      service: services[0] ?? null,
      services,
      data: workers.data,
      pagination: {
        page,
        limit,
        total: workers.total,
        totalPages,
        hasNext: page < totalPages,
      },
      near: options.lat !== undefined && options.lng !== undefined,
      radiusKm: clamp(options.radiusKm ?? DEFAULT_RADIUS_KM, 1, MAX_RADIUS_KM),
    };
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}
