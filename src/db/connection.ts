import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from './index';

/**
 * Shared PostgreSQL pool + Drizzle handle for Better Auth.
 *
 * This lives outside Nest's DI so `auth.ts` can be evaluated both by the app
 * and by `@better-auth/cli generate` (which executes the config standalone
 * to emit the auth schema). The pool is created lazily — constructing it
 * never connects; the first query (or the first auth request) does.
 *
 * Business tables only: the generated `auth-schema.ts` is merged at the
 * schema index (`src/db/index.ts`) used by drizzle-kit and DrizzleService.
 */
const pool = new Pool({
  connectionString: process.env.DATABASE_URL ?? '',
});

export const db = drizzle(pool, { schema });
