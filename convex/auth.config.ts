import type { AuthConfig } from 'convex/server';

/**
 * Convex accepts Better Auth's ES256 JWT (`jwt()` plugin).
 *
 * `issuer`/`audience` are pinned to the constants configured in
 * `src/auth/auth.ts`; `AUTH_JWKS_URL` points at the API's public
 * `/api/auth/jwks` endpoint. Convex fetches that URL from the cloud, so it must
 * be publicly reachable (use a tunnel when running the API locally).
 */
const issuer = process.env.AUTH_JWT_ISSUER ?? 'servio';
const audience = process.env.AUTH_JWT_AUDIENCE ?? 'servio';
const jwks = process.env.AUTH_JWKS_URL ?? '';

export default {
  providers: [
    {
      type: 'customJwt',
      applicationID: audience,
      issuer,
      jwks,
      algorithm: 'ES256',
    },
  ],
} satisfies AuthConfig;
