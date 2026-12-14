import 'reflect-metadata';
import { Inject, Injectable } from '@nestjs/common';
import { CONFIG } from '../config/config.module';
import { LOGGER } from '../config/config.module';
import type { AppConfig } from '../config/config';
import type { Logger } from 'pino';

/**
 * U06 — Google Geocoding API client (optional).
 *
 * Without GOOGLE_MAPS_API_KEY the service returns null — the address is then
 * only savable when the client sends a map pin (lat/lng) itself, which is the
 * primary flow anyway ("drop pin on map + geocoding", docs/02 A1.3).
 *
 * Failures never bubble: a failed geocode is a null result + a log line,
 * leaving the caller to decide (the addresses service 422s when coordinates
 * are mandatory).
 */
@Injectable()
export class GeocodeService {
  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  /** Resolves a free-text address to coordinates, or null when unavailable. */
  async geocode(query: string): Promise<{ lat: number; lng: number } | null> {
    const apiKey = this.config.googleMapsApiKey;
    if (!apiKey) return null;

    const url = new URL('https://maps.googleapis.com/maps/api/geocode/json');
    url.searchParams.set('address', query);
    url.searchParams.set('key', apiKey);

    try {
      const res = await fetch(url);
      if (!res.ok) {
        this.logger.warn(
          { status: res.status },
          'geocode request failed (HTTP %s), proceeding without coordinates',
          res.status,
        );
        return null;
      }
      const body: unknown = await res.json();
      const location = extractFirstLocation(body);
      if (!location) {
        this.logger.warn('geocode returned no usable result: %s', query);
        return null;
      }
      return { lat: location.lat, lng: location.lng };
    } catch (err) {
      this.logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'geocode threw, proceeding without coordinates',
      );
      return null;
    }
  }
}

function extractFirstLocation(
  data: unknown,
): { lat: number; lng: number } | null {
  if (typeof data !== 'object' || data === null) return null;
  const body = data as { results?: Array<unknown>; status?: string };
  if (body.status !== 'OK' || !Array.isArray(body.results)) return null;

  const first = body.results[0];
  if (typeof first !== 'object' || first === null) return null;
  const geometry = (first as { geometry?: unknown }).geometry;
  if (typeof geometry !== 'object' || geometry === null) return null;
  const location = (geometry as { location?: unknown }).location;
  if (typeof location !== 'object' || location === null) return null;
  const { lat, lng } = location as { lat?: unknown; lng?: unknown };
  if (typeof lat !== 'number' || typeof lng !== 'number') return null;
  return { lat, lng };
}
