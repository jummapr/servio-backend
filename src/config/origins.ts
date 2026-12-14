/**
 * Trusted-origin resolution for Better Auth's CSRF check and the Nest CORS
 * allow-list (both must agree, otherwise a request that passes one is rejected
 * by the other).
 *
 * Why the mobile apps are trusted by default: React Native's `fetch` never
 * sets an `Origin` header, so a stale session cookie attached by the OS cookie
 * jar makes Better Auth reject every auth POST with
 * 403 MISSING_OR_NULL_ORIGIN. The apps work around it by sending their custom
 * scheme explicitly (`Origin: workerapp://` — see each app's
 * `src/lib/api-client.ts`), so the server has to trust that scheme.
 *
 * This is safe to hardcode: a custom scheme is only ever asserted by a native
 * app that registered it — no web page can forge `Origin: workerapp://`, so
 * trusting it cannot be abused for cookie CSRF against the dashboard.
 */

/**
 * Custom schemes of our own production builds — one per app, taken from that
 * app's `app.json` `scheme` (`worker-app` → `workerapp`, `customer-app` →
 * `customerapp`). Keep this in step with the apps: a scheme missing here makes
 * every auth POST from that app fail with "Invalid origin".
 */
export const NATIVE_APP_ORIGINS = [
  'workerapp://',
  'customerapp://',
  // No app in this repo uses this scheme any more; it stays so installs built
  // with it can still authenticate. Drop it once no such build is in the wild.
  'serviceapp://',
] as const;

/**
 * Origins only a development machine can produce: the Expo dev server
 * (`expo://` / `exp://` from Expo Go & dev clients, `http://localhost:8081`
 * for the web target). Excluded from production — TestFlight/Play builds use
 * the app scheme above, and no browser can forge a custom-scheme origin.
 */
export const EXPO_DEV_ORIGINS = [
  'expo://',
  'exp://',
  'http://localhost:8081',
  'http://127.0.0.1:8081',
  'http://localhost:19006',
  'http://127.0.0.1:19006',
] as const;

/** Any loopback web origin, e.g. the dashboard on http://localhost:3001. */
export const LOOPBACK_ORIGIN_PATTERN =
  /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/** Split the comma-separated `BETTER_AUTH_TRUSTED_ORIGINS` value. */
export function parseOrigins(raw: string | undefined | null): string[] {
  return (raw ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function unique(origins: readonly string[]): string[] {
  return [...new Set(origins)];
}

/**
 * The effective trusted-origin list: whatever the env var declares (the web
 * dashboard, etc.) plus our own app schemes, plus the Expo dev-server origins
 * outside production. Order is stable and de-duplicated so tests and the
 * import-time origin resolution stay in sync.
 */
export function resolveTrustedOrigins(
  raw: string | undefined | null,
  isProd: boolean,
): string[] {
  return unique([
    ...parseOrigins(raw),
    ...NATIVE_APP_ORIGINS,
    ...(isProd ? [] : EXPO_DEV_ORIGINS),
  ]);
}

/**
 * CORS `origin` option.
 *
 * - Production: the allow-list only — never `*`.
 * - Development without an explicit allow-list: allow anything (the previous
 *   behaviour when the env var was empty), so the dashboard and the Metro
 *   server work out of the box.
 * - Development with an allow-list: the list plus any loopback origin, so
 *   `http://localhost:3001` keeps working without enumerating every port.
 *
 * Requests without an `Origin` header (native fetch) are unaffected either
 * way: the `cors` package only reflects the header when one is present.
 */
export function resolveCorsOrigin(
  trustedOrigins: string[],
  isProd: boolean,
  hasConfiguredList: boolean,
): (string | RegExp)[] | boolean {
  if (isProd) return trustedOrigins;
  if (!hasConfiguredList) return true;
  return [...trustedOrigins, LOOPBACK_ORIGIN_PATTERN];
}
