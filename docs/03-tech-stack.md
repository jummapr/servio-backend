# SERVIO — Technology Stack (revised for backend-first build)

> Per the current decision: **backend-only repo**, no monorepo, no Docker. You host PostgreSQL yourself and give the app a `DATABASE_URL` in `.env`. Auth ships fast with **Better Auth**; data access is **Drizzle ORM** on **PostgreSQL**.
> Every choice still follows best practice from the loaded skills: layered architecture, repository pattern, typed validation, structured logging, Redis-or-DB rate limits, health checks, graceful shutdown, test pyramid.

---

## 1. The stack at a glance

| Concern | Choice (primary) | Alternative(s) |
|---|---|---|
| Language | **TypeScript** (shared types across API + future apps) | — |
| Backend framework | **NestJS 10+** (modular, DI, controller/service/repository) | Fastify + custom layering |
| ORM / DB access | **Drizzle ORM** + `pg` pool (SQL-first, typed, light) | Prisma |
| Primary DB | **PostgreSQL 16** — your own instance; `DATABASE_URL` in env | — |
| Geo | **PostGIS** if your provider supports it (recommended); haversine fallback | — |
| Auth | **Better Auth** (phone OTP plugin + email/password + two-factor; session cookie for web, bearer for mobile) | custom JWT (more work) |
| Realtime | **Convex** live projection (PostgreSQL remains the source of truth; the API mirrors committed rows) | native WebSocket |
| Background jobs | **DB-sweeper + in-process timers at MVP** (no Redis needed); BullMQ when Redis exists | RabbitMQ |
| Payments (India) | **Razorpay** (orders, UPI, payouts via RazorpayX) | PayU, Cashfree |
| OTP SMS | **MSG91 / Twilio** — wired into Better Auth `phoneNumber` plugin `sendOTP` | 2Factor.in |
| Maps | **Google Maps Platform** (geocode, autocomplete) | Mapbox / OSM |
| Object storage | **Cloudflare R2 / AWS S3** (presigned uploads) | GCS |
| Mobile apps | Future repos: React Native (Expo) — **not built now** | Flutter |
| Admin panel UI | Future repo: Next.js — **not built now** (admin APIs built now) | — |
| Logging/metrics | **Pino** (structured) + **Sentry** + OpenTelemetry later | — |
| Deploy | Plain Node via **PM2/systemd** behind **Caddy/Nginx** (HTTPS); **no Docker** | — |
| Testing | **Vitest + Supertest** against a separate test DB (`TEST_DATABASE_URL`) — no Docker/Testcontainers | Jest |

---

## 2. Why these choices

### Backend framework: NestJS + TypeScript
- Module-per-domain (`AuthModule`, `WorkersModule`, `JobsModule`, `PaymentsModule`…) maps cleanly to the layered pattern: controllers → services → repositories.
- DI container built in → unit tests with mocked repositories are trivial.
- Guards/RBAC primitives ideal for **RBAC** (customer / worker / admin) and validation pipeline.
- `app.all("/api/auth/*", toNodeHandler(auth))` mounts Better Auth in one line.
- The Convex sync service mirrors committed PostgreSQL rows into the live projection; there is no in-process WebSocket gateway to scale.

### Database: PostgreSQL — **your own connection string**
- Marketplace = money → ACID. PostgreSQL is the correct default for a marketplace ledger (over MongoDB).
- You keep your PostgreSQL instance wherever you like and pass `DATABASE_URL` in `.env` (e.g. Neon, Supabase, RDS, Railway, or a local Postgres) — the app does not care.
- **PostGIS** makes geolocation matching a first-class indexed query (`ST_DWithin`). If your provider doesn't support PostGIS, fall back to haversine-within-radius in a query layer for MVP (slower at scale, fine to start).
- JSONB columns for flexible parts (request wizard answers, worker skills) → Mongo-like flexibility without losing joins/transactions.

### ORM: Drizzle
- SQL-first, typed, zero magic — close to raw SQL semantics with TS inference.
- `drizzle-kit generate && drizzle-kit migrate` produce real, reviewable migration files.
- Better Auth ships schema generation for Drizzle: `npx @better-auth/cli generate --output src/db/auth-schema.ts` → then `drizzle-kit` handles both auth + business tables in one migration set.
- (Drizzle adapters: `drizzleAdapter(db, { provider: "pg" })` from `better-auth/adapters/drizzle`.)

### Auth: Better Auth (instead of hand-rolled JWT)
Why Better Auth wins for this product:
- **Phone OTP plugin** covers the required "login with mobile OTP" end-to-end (send/verify OTP, store hashed, rate limit).
- **Two-factor plugin** (TOTP) for admin accounts without building it.
- **Sessions**: cookie for web/admin, `Authorization: Bearer` for mobile apps (works great with the future Expo client, `@better-auth/expo`).
- Built-in **rate limiting** (storage `"database"` when no Redis), CSRF/origin protection, session security defaults, and **database hooks** for audit logging.
- Single codebase to own; you can still extend with `hooks`/`additionalFields` (e.g. `role`, `kycStatus`).

### Redis: optional, not required at MVP
- You only asked to connect Postgres yourself — so the MVP runs **without Redis**:
  - Rate limits for Better Auth → `storage: "database"`.
  - Background jobs (request expiry, OTP purge, payout batches) → a **DB-sweeper** service (poll due rows every 30s) + in-process timers. Simple, reliable, no extra infra.
  - Live updates fan out through the managed Convex deployment, not an in-process socket server.
- Add Redis later for: BullMQ queue, hot-path caching, secondary-storage rate limits — when traffic demands it (`REDIS_URL` in env, code paths already abstracted).

### Payments: Razorpay (unchanged)
- UPI-first India flow; auto-escrow for online payments (deduct commission at settle); **RazorpayX** payouts; subscriptions for the later premium worker plan; refund API.
- Always **idempotency** (`Idempotency-Key`), webhook signature verification, ledger reconciliation.

### Deployment: no Docker
- `npm run build` → `node dist/main.js` (API) and `node dist/workers.js` (background sweeper).
- Run under **PM2** (fork/cluster) or systemd; TLS terminated by **Caddy** (auto-HTTPS) or Nginx in front; domain → `BETTER_AUTH_URL`.
- Env vars in a git-ignored `.env` (never committed) + a documented `.env.example`.

---

## 3. Environment variables (`.env.example`)

```env
# Core
NODE_ENV=development
PORT=3000

# Database — YOUR PostgreSQL connection string
DATABASE_URL=postgresql://user:password@host:5432/servio
TEST_DATABASE_URL=postgresql://user:password@host:5432/servio_test

# Better Auth
BETTER_AUTH_SECRET=            # openssl rand -base64 32
BETTER_AUTH_URL=http://localhost:3000
# BETTER_AUTH_TRUSTED_ORIGINS= # comma-separated origins when apps go live

# Convex live layer (empty CONVEX_URL disables the mirror; REST keeps working)
CONVEX_URL=
CONVEX_INTERNAL_SECRET=        # shared secret for the sync mutations

# SMS (phone OTP via Better Auth phoneNumber plugin)
MSG91_AUTH_KEY=                # or TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN

# Payments
RAZORPAY_KEY_ID=
RAZORPAY_KEY_SECRET=
RAZORPAY_WEBHOOK_SECRET=

# Maps
GOOGLE_MAPS_API_KEY=

# Object storage (presigned uploads)
S3_ENDPOINT=
S3_ACCESS_KEY=
S3_SECRET_KEY=
S3_BUCKET=

# Optional (later)
REDIS_URL=                     # empty at MVP
```

---

## 4. Key implementation notes (loaded-skill takeaways)

1. **Better Auth Drizzle adapter needs a live `db` instance:**
   ```ts
   import { drizzle } from "drizzle-orm/node-postgres";
   import { Pool } from "pg";
   import * as schema from "./db/schema";          // business tables
   import * as authSchema from "./db/auth-schema"; // generated by Better Auth CLI

   const pool = new Pool({ connectionString: process.env.DATABASE_URL });
   export const db = drizzle(pool, { schema: { ...schema, ...authSchema } });
   ```
2. **Generate + migrate (both auth and business tables):**
   ```bash
   npx @better-auth/cli generate --output src/db/auth-schema.ts
   npx drizzle-kit generate   # creates migration SQL for everything
   npx drizzle-kit migrate    # applies to DATABASE_URL
   ```
   Re-run the generate step after adding Better Auth plugins.
3. **Better Auth config must include:**
   - `database: drizzleAdapter(db, { provider: "pg" })`
   - `phoneNumber` plugin (OTP via `sendOTP` hook → MSG91/Twilio)
   - `twoFactor` plugin (admin TOTP)
   - `user.additionalFields: { role, kycStatus, ... }` for RBAC
   - `rateLimit.storage: "database"` at MVP
   - `trustedOrigins` for future app domains; `useSecureCookies: true` in prod
4. **Never** set `disableCSRFCheck`/`disableOriginCheck`; verify webhooks with the signature; keep OTP resend throttled (15/10min-ish, per Better Auth per-endpoint rules).
5. **Money** stays integer-paise with an append-only double-entry ledger (see `04-database-schema.md`) — non-negotiable for commission math.

---

## 5. If you want an even simpler backend (when not to fight NestJS)

| Scenario | Cheaper option |
|---|---|
| You want the absolute minimal server | Fastify + a plain TS module structure (skip NestJS DI) |
| You want managed auth REST-only (no session strings) | Better Auth works framework-agnostic; mount it with `toNodeHandler` on Hono/Express too |
| You want to skip background jobs entirely at MVP | Feasible: expire requests on read + one cron; but the sweeper is ~1 task so keep it |

---

## 6. What we deliberately dropped (to match "backend-only, no Docker")

- Monorepo workspace — removed; this repo is only the backend.
- Docker images / docker-compose — removed; plain Node processes.
- Testcontainers — removed; tests run against `TEST_DATABASE_URL`.
- Hand-rolled JWT + refresh rotation — replaced by Better Auth sessions/bearer.
- Managed RDS/ElastiCache provisioning — replaced by "you supply `DATABASE_URL`".
- Next.js admin panel — deferred to a separate repo; the backend exposes admin APIs now.

---

*Next: [`04-database-schema.md`](04-database-schema.md)*