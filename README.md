# SERVIO — Backend

> **Real-time, on-demand home-services marketplace** — "Rapido/Uber for home services."

This repository is the **SERVIO backend only** (API + background workers + admin API). The mobile apps (Customer + Worker) and the Admin Panel UI are planned as separate repositories and are not built here.

## Stack

| Layer | Choice |
|---|---|
| Language / framework | TypeScript (strict) + **NestJS 11** (modular monolith) |
| ORM | **Drizzle ORM** + `pg` pool |
| Database | **PostgreSQL 16** — you provide the connection string via `DATABASE_URL` (no Docker, no local Postgres assumption) |
| Auth | **Better Auth** (phone OTP for apps, email+password + 2FA for admin) |
| Config | **Zod**-validated env (fail-fast boot) |
| Logging | **Pino** structured JSON + pino-http request logs (redaction, request-id correlation) |
| Health | `/health/liveness` (process) + `/health/readiness` (DB ping → 200/503) |
| Testing | **Jest** unit + **Supertest** integration against `TEST_DATABASE_URL` |
| Deploy | Plain Node processes on a VPS/cloud host behind HTTPS — **no Docker** |

## Docs

Start with the overview, then branch into what you need:

| Doc | What it covers |
|---|---|
| [`docs/00-overview.md`](docs/00-overview.md) | Vision, the SERVIO loop, anti-bypass, revenue model |
| [`docs/01-architecture.md`](docs/01-architecture.md) | System architecture, realtime, matching, data flows |
| [`docs/04-database-schema.md`](docs/04-database-schema.md) | Data model (tables, indexes, ledger, geo) |
| [`docs/06-backend-tasks.md`](docs/06-backend-tasks.md) | Granular backend task breakdown (phases) |
| [`docs/08-mvp-scope-roadmap.md`](docs/08-mvp-scope-roadmap.md) | MVP scope, timeline, launch playbook |
| [`docs/09-booking-fee.md`](docs/09-booking-fee.md) | ₹149 mandatory booking advance — mobile flow, API contract, cancellation rules |

## Getting started

1. Create a PostgreSQL database (any managed or local Postgres; enable the **PostGIS** extension if your provider offers it — it supercharges geo matching), copy `.env.example` → `.env`, and set `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`.
2. `npm install`
3. `npm run dev` (or `npm run start`)

```bash
npm install
cp .env.example .env   # then fill in real values
npm run dev
```

## Scripts

| Script | What it does |
|---|---|
| `npm run dev` | Run with hot reload (watch mode) |
| `npm run start` | Run once |
| `npm run start:prod` | Run the compiled output (`node dist/src/main`) |
| `npm run build` | Compile with `nest build` |
| `npm run lint` | ESLint + Prettier fix |
| `npm run format` | Reformat `src/` and `test/` |
| `npm run test` | Jest unit tests |
| `npm run test:e2e` | Supertest e2e tests |
| `npm run db:generate` | Drizzle: emit migration SQL from schema changes |
| `npm run db:migrate` | Drizzle: apply migrations to `DATABASE_URL` |
| `npm run convex:dev` | Push the `convex/` functions to the dev deployment in watch mode |
| `npm run convex:deploy` | Push the `convex/` functions to the production deployment |
| `npm run convex:backfill` | Copy existing PostgreSQL rows into the Convex projection (idempotent; `[table …]` optional) |

## Convex live layer

PostgreSQL stays the transactional source of truth; Convex serves the read-only
live projection. The API mirrors committed changes through database triggers +
`LISTEN/NOTIFY`, and every client query is scoped to the caller's Better Auth
user id.

- **Dev deployment**: `original-rook-764` — `npx convex dev` (or
  `npm run convex:dev`) keeps it in sync while you work.
- **Production deployment**: `tame-schnauzer-47` — deploy with
  `npx convex deploy --env-file .env.production` (the gitignored
  `.env.production` holds a production deploy key), then point the API's
  `CONVEX_URL` and the apps' `EXPO_PUBLIC_CONVEX_URL` at
  `https://tame-schnauzer-47.convex.cloud`.
- **Environment**: set `CONVEX_INTERNAL_SECRET`, `AUTH_JWT_ISSUER`,
  `AUTH_JWKS_URL` and `AUTH_JWT_AUDIENCE` on each deployment
  (`npx convex env set --deployment <ref> …`). The issuer/JWKS values are the
  public API's `BETTER_AUTH_URL` and `<BETTER_AUTH_URL>/api/auth/jwks`.
- **Backfill** after provisioning or switching a deployment:
  `CONVEX_URL=https://tame-schnauzer-47.convex.cloud DATABASE_URL=… npm run convex:backfill`.
- Leaving `CONVEX_URL` empty disables the mirror; REST keeps working and the
  apps simply lose live updates.

## Database (Drizzle)

- **Schema** lives in `src/db/index.ts` — the merged index of `src/db/schema.ts` (business tables) and `src/db/auth-schema.ts` (Better Auth, regenerated with `npx @better-auth/cli generate --output src/db/auth-schema.ts`); one `db:generate` / `db:migrate` covers everything.
- **Config**: `drizzle.config.ts` (reads `DATABASE_URL` from `.env`, `strict: true` so drift fails loudly). Migrations land in `drizzle/` and are committed.
- **Runtime**: `DrizzleService` (`src/db/`) lazily wraps the shared `pg` pool (`DbService`) in a typed `drizzle(pool, { schema })` handle — injectable via `@Inject(DbService)` / `DrizzleService`. The pool stays lazy, so a down database never blocks boot.
- Conventions per `docs/04-database-schema.md`: UUID PKs, `created_at`/`updated_at`, money as integer paise, JSONB bags, `text` FKs into Better Auth tables.

## Authentication (Better Auth)

- **Config** lives in `src/auth/auth.ts` — `drizzleAdapter(db, { provider: 'pg' })` over the shared pool, with `user.additionalFields` for RBAC/profile: `role` (customer/worker/admin, server-managed), `status`, `avatarUrl`, `language` (per `docs/04-database-schema.md` §1).
- **Client session** fields flow through the generated `user`/`session`/`account`/`verification`/`two_factor`/`rate_limit` tables (migrations `drizzle/0001→0002`).
- **Authentication is mobile-OTP only** (no email/password): `POST /api/auth/phone-number/send-otp` → `POST /api/auth/phone-number/verify` (auto-signup on first verify: `role=customer`, temp email placeholder). Admin TOTP 2FA is configured via the `twoFactor` plugin. Rate limiting is DB-backed (5 OTP sends / 10 min; 10 verify attempts / 10 min).
- **Bearer auth for mobile**: the `bearer` plugin accepts `Authorization: Bearer <session token>` (returned by OTP verify); web/admin use the session cookie. Our `AuthGuard` (`src/auth/guards/`) accepts both, attaches the session user to `req.user`, rejects non-`active` accounts (403), and pairs with `RolesGuard` + `@Roles('admin')` (U05). Handlers read the user via `@CurrentUser()`.
- **SMS delivery**: Twilio is used when `TWILIO_*` is set, else MSG91 when `MSG91_AUTH_KEY` is set, else the OTP prints to the log (`[dev-otp] +91…: 123456`) — including production, so the flow stays testable without credentials. `SMS_LOG_OTP=true` forces the log output even with credentials. Add your MSG91 template id in `src/sms/msg91.ts`.

## Phase 1 additions (guards, addresses, uploads, audit)

| Task | What exists |
|---|---|
| U05 guards | `AuthGuard` / `RolesGuard` / `@Roles()` / `@CurrentUser()` in `src/auth/guards/`; `UsersController` refactored to use them |
| U06 address book | `addresses` table (migration `0003`); `GeocodeService` (Google, optional), owner-scoped CRUD on `GET/POST/PATCH/DELETE /api/v1/addresses`; `lat/lng` required or geocoded (422 otherwise); one default per user; PostGIS `geom` deferred by design |
| U07 uploads | `POST /api/v1/uploads/presign` → `{ key, upload: { url, publicKey, token, expire, signature, fileName, folder, useUniqueFileName }, contentType, expiresInSeconds }`; client POSTs the file bytes straight to ImageKit as multipart/form-data using the signed `upload` bundle (avatar, kyc_document, request_photo, job_evidence; `.jpg`, size caps). Configure `IMAGEKIT_PUBLIC_KEY` / `IMAGEKIT_PRIVATE_KEY` / `IMAGEKIT_URL_ENDPOINT`; a missing config returns a clear 422 |
| U08 audit | `audit_log` table (append-only) + `databaseHooks.session.create/delete` best-effort writes; admin listing in `AuditService` |

## Phase 2 (Catalog & Requests)

| Task | What exists |
|---|---|
| R01 Catalog | 10 seeded categories (auto-seed on boot at first sweep, idempotent upsert); public `GET /api/v1/services[/:id]`; admin CRUD on `GET/POST/PATCH /api/v1/admin/services` (+`/seed` reseed) |
| R02 Wizard | `service_questions` per service; admin CRUD under `/api/v1/admin/services/:id/questions`; the public service-detail contract includes `questions`; request-create validates answers (required + select options → 400 `VALIDATION_ERROR`) |
| R03–R05 Requests | `POST /api/v1/requests` (fire-and-forget offer broadcast, status `searching`, TTL + start radius 5km), list with status filter + pagination, detail (owner) with offers, `PATCH /:id` pre-match cancel with reason (409 after) |
| R07 Matching | `CandidateProvider` interface + `HaversineCandidateProvider` (distance + `(5-rating)*200` rank); SQL preselects active+approved+skill+online workers |
| R08 Broadcast | `request_offers` rows (`sent`) + in-app notification per candidate on create and on every radius expansion; sweeper re-runs it after each +1km bump |
| R09 Accept/decline | `POST /api/v1/worker/offers/:id/accept|decline`; single winner enforced with `FOR UPDATE` row lock on the request (no Redis needed) — losers get 409 and their offer flips `taken_by_other` |
| R06/R10 Sweeper | 30s in-process sweeper (`SweeperService`): expires overdue requests → `expired` + notification, bumps `radius_km` +1 up to 10km every 3 min and re-broadcasts, marks online-but-stale (>90s) presence offline |
| Worker API (W01-lite) | `POST /api/v1/worker/register`, `GET /me`, `POST /skills`, `POST /presence` (online + lat/lng upsert); workers match only when `kyc_status=approved` + `status=active` (Phase 3 adds the KYC review API) |
| Notifications | `GET /api/v1/notifications`, `GET /api/v1/notifications/unread-count` — the persisted read-state store Phase 6 push/WS builds on |

## Config & logging

- **Configuration** is validated once at boot with Zod (`src/config/`) — a missing or malformed `DATABASE_URL` (or a short `BETTER_AUTH_SECRET` in production) exits with a descriptive error instead of starting half-configured. Inject `AppConfig` (use `@Inject(CONFIG)`) rather than reading `process.env`.
- **Logs** are structured JSON via Pino: application logs plus one access line per HTTP request (request-id correlation via `x-request-id`, 5xx at error level). Secrets are redacted at write time — authorization/cookie headers, passwords, tokens, Aadhaar/bank numbers. Set `PRETTY_LOGS=true` in development for human-readable output.
- **Health checks** (`src/health/`): `/health/liveness` always 200; `/health/readiness` pings the DB (`SELECT 1`, 15s bound) → 200 `{status:'ok',db:'up'}` or 503 `{status:'degraded',db:'down'}`. The pool is lazy, so a down database never prevents boot (the generous bound accommodates cold Neon/TLS connects). Probes are excluded from access logs.

## Errors

Every API error follows the documented contract (`docs/05-api-design.md`): `{error:{code,message,details?}}` with HTTP status from a fixed map (400 VALIDATION_ERROR, 401 UNAUTHORIZED, 403 FORBIDDEN, 404 NOT_FOUND, 409 CONFLICT, 422 UNPROCESSABLE, 429 RATE_LIMITED, 500 INTERNAL). Throw an `AppError` subclass (`src/common/errors.ts`) in services; a global filter (`src/common/filters/`) maps it, handles Nest `HttpException`s, and **never leaks internal messages/stacks in production** (generic 500 + logged internals). Demo routes `/demo/validation-error` and `/demo/not-found` show the shape until real endpoints land.

## Graceful shutdown

On `SIGTERM`/`SIGINT` the app drains in-flight HTTP requests, closes idle keep-alive connections, closes the PostgreSQL pool, flushes logs, and exits 0 (`app.enableShutdownHooks(['SIGTERM','SIGINT'], { useProcessExit: true })`). Verified by `test/graceful-shutdown.e2e-spec.ts`.

## Phase 3 (Worker onboarding & KYC)

| Task | What exists |
|---|---|
| W02 KYC docs | `POST /api/v1/worker/kyc-document` (presigned S3 key, status `pending`), `GET /api/v1/worker/kyc-documents` — aadhaar_front/back, face_photo, pan |
| W04 Payout bank | `POST /api/v1/worker/bank` — account number stored **AES-256-GCM encrypted** (`CryptoService`, `ENCRYPTION_KEY` required in prod); API returns the masked form only; verified at-rest ciphertext contains no plaintext |
| W05 Dashboard | `GET /api/v1/worker/me` now includes `documents`, masked `bank`, and `dues` alongside profile/location/skills |
| W06 Admin queue | `GET/POST /api/v1/admin/workers` (filter `?kyc=`, `?status=`), `GET /:id` full dossier, `POST /:id/kyc {action: approve\|reject, reason}` (settles all pending docs + flips worker `kyc_status`), `PATCH /:id/status` |
| W07 Dues gate | `worker_due` table; `OffersService.accept` rejects a worker with `dues_paisa > 0` (409, "clear dues before accepting new jobs" — enforced anti-bypass, docs/00 §5); `GET /api/v1/worker/dues`; clearing is the Phase 5 UPI flow |

## Phase 4 (Job lifecycle & OTP trust)

| Task | What exists |
|---|---|
| J01 Job entity | `OffersService.accept` now also creates the `jobs` row (`quote_pending`); state machine lives in `src/jobs/job-state.ts` (transition table + actor rules) |
| J02 Quote | `POST /api/v1/worker/jobs/:id/quote` — amount/note/duration, soft ceiling = service band high × 1.5 (422 over it); 10-min quote expiry swept by `SweeperService` (`quote_timeout`) |
| J03 Approve/reject | `POST /api/v1/jobs/:id/quote/approve|reject` — reject cancels the job, returns request to `searching`, frees the worker's offer, re-broadcasts |
| J04 Start OTP | customer `POST /start-otp/reveal` (generates, 6-digit, 5-min TTL, AES-GCM at rest); worker `POST /start-otp/verify` with 3-attempt lockout |
| J05 Complete OTP | `POST /worker/jobs/:id/done` → `POST /complete-otp/verify` (+materials) → `completed`, `jobs_completed+1` |
| J06 Timeline | `GET /api/v1/jobs/:id` returns full immutable `job_status_events` timeline + evidence + rating; admin deep view includes private worker feedback |
| J07 Cancellations | customer pre-start `POST /jobs/:id/cancel`; admin `POST /admin/jobs/:id/action` (`cancel_after_start`/`dispute`) |
| J08 Rating | `POST /jobs/:id/rating` (stars/tags/comment, once per job) → `rating_avg`/`rating_count` recalc on `workers` (`numeric(4,2)`); private `POST /worker/jobs/:id/feedback` |
| J09 Evidence | `POST /jobs/:id/evidence` + worker variant (photo keys / notes) shown on the job card |

## Phase 5 (Payments, wallet & commission)

| Task | What exists |
|---|---|
| P01 Provider | `PaymentProvider` interface + `LocalPaymentProvider` (demo, no creds needed) + `RazorpayProvider` (orders/refunds/webhook-signature when `RAZORPAY_*` set) |
| P02 Online | `POST /jobs/:id/payment/online` (idempotent order) → `POST /online/confirm` (or `POST /api/v1/webhooks/razorpay`) → commission snapshot → worker wallet `job_credit` (amount − commission), `jobs.payment_method=online` |
| P03 Offline | `POST /jobs/:id/payment/offline-marker` → commission recorded as **pending dues** (`worker_due`) + notification |
| P04 Commission | `CommissionService` snapshots the service % at payment time (round-half-up paise) |
| P05 Ledger+Wallet | append-only double-entry `ledger_entries` (every movement, balance-after snapshot); `wallets` owned by worker/customer, balance only via ledger |
| P06 Dues clear | `POST /api/v1/worker/dues/clear` debits the worker wallet (`commission_cleared`); accept stays blocked while dues > 0 |
| P07 Payouts | `POST /api/v1/payouts` (worker) → admin `POST /admin/payouts/:id/approve` → `POST /process` (debit + `payout` ledger row, lock released); bank from W04 |
| P08 Refund | admin `POST /admin/jobs/:id/refund` (full/partial) → gateway refund + **customer wallet credit** (`refund` ledger), payment `refunded` |
| P09 Booking advance | Mandatory **₹149** paid before a request is created (`booking_payments`, `POST /api/v1/bookings/payment/online` → confirm/webhook). The request claims it once (`applied`); the final payment deducts it (`₹800 quote − ₹149 = ₹651 due`, see `GET /jobs/:id` → `payable`). Customer cancellation **forfeits** it (no refund); request expiry releases it for reuse. The worker is still settled on the full quote minus commission. Config: `BOOKING_FEE_PAISA` (default 14900); kill switch `booking_fee_enabled` |

## Phase 6 (Real-time & messaging)

| Task | What exists |
|---|---|
| RT01 Live projection | `convex/` schema + sync upserts; PostgreSQL triggers `LISTEN/NOTIFY` the committed row id and `ConvexSyncListener` mirrors it (idempotent, at-least-once); `npm run convex:backfill` copies existing rows |
| RT02 Notifications live | Every persisted notification is mirrored to Convex and pushed live to the user's feed; `PATCH /api/v1/notifications/read` (+`/:id`) clears the badge; `GET unread-count` |
| RT03 Devices + push | `POST /api/v1/devices` (upsert by user+token, android/ios); `PushService` fans out to registered tokens (dev-log until FCM creds; `firebase-admin` slot ready) |
| RT04 SMS fallback | `SmsService` with per-event templates (request_new / job_otp / request_expired / worker_accepted); dev-log, MSG91-ready in prod |
| RT05 Presence + location | `POST /api/v1/worker/heartbeat` (GPS fix optional) keeps `worker_locations` fresh → mirrored to Convex; customer map reads `jobs.workerLocation` |
| RT06 Chat | `chat_messages` table; `POST /api/v1/jobs/:id/chat` persists and the Convex `chat.list` feed appends it; REST `GET /api/v1/jobs/:id/chat`, `/chat/unread`, `POST /chat/read`; participant-guarded |
| RT07 Convex auth | Better Auth `jwt()` plugin (`ES256`, issuer `BETTER_AUTH_URL`, audience `servio`); mobile clients fetch `GET /api/auth/token` and Convex verifies against `/api/auth/jwks` |


## Roadmap

The build plan lives in [`docs/06-backend-tasks.md`](docs/06-backend-tasks.md). Phase 0–6 are done (foundations, Better Auth, catalog & requests & matching, KYC, job lifecycle & OTP trust, payments & wallet, real-time Convex projection/push/chat). Next is **Phase 7 (Admin & ops APIs)**: dashboard metrics, broadcast composer, feature flags, audit endpoints — then Phase 8 (hardening, load tests, deploy). See [`docs/08-mvp-scope-roadmap.md`](docs/08-mvp-scope-roadmap.md) for the full backend MVP scope and timeline.