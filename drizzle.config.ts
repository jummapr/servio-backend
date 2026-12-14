import 'dotenv/config';
import { defineConfig } from 'drizzle-kit';

/**
 * Drizzle Kit configuration — the single source of truth for generating and
 * applying migrations. The schema index picks up both the Better Auth tables
 * (added in Phase 1 via `npx @better-auth/cli generate --output
 * src/db/auth-schema.ts`) and SERVIO's business tables as they land.
 *
 * Commands:
 *   npm run db:generate   # new migration SQL from schema changes
 *   npm run db:migrate    # apply migrations to DATABASE_URL
 */
export default defineConfig({
  schema: './src/db/index.ts',
  out: './drizzle',
  dialect: 'postgresql',
  strict: true, // fail on schema drift instead of silently accepting
  dbCredentials: {
    url: process.env.DATABASE_URL ?? '',
  },
});