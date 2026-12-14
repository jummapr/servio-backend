import 'reflect-metadata';

/**
 * R06 — matching/lifecycle constants (docs/02 A3.5: request expiry countdown,
 * auto radius-expand; docs/01 §10: 5 km start, +1 km bump).
 */
export const REQUEST_START_RADIUS_KM = 5;
export const REQUEST_MAX_RADIUS_KM = 10;
export const REQUEST_RADIUS_STEP_KM = 1;
export const REQUEST_TTL_MINUTES = 30;
export const REQUEST_EXPAND_INTERVAL_MS = 3 * 60 * 1000; // 3 min per bump
export const OFFER_BROADCAST_LIMIT = 10;
export const SWEEPER_INTERVAL_MS = 30_000; // docs/06 R06: poll every 30s
