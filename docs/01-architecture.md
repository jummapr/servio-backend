# SERVIO — System Architecture

> Design goal: a **reliable real-time marketplace** with a clear, layered, testable server that starts as one modular monolith and grows into microservices only when needed.

---

## 1. Architecture principles

1. **Modular monolith first** (per backend best practice: "start monolith, split when needed").
   - One deployable API + job workers.
   - Clear module boundaries (users, workers, services, requests, jobs, payments, notifications, admin).
   - Later extraction: payments, notifications, matching can become separate services.
2. **Database is the source of truth**; Redis is a cache/transient state only.
3. **Job state machine is authoritative & serialized** — every job transition is an explicit, guarded change (see `05-api-design.md`).
4. **Fail-safe real-time** — Convex subscriptions for the live UI, with REST always authoritative; push + SMS as always-on fallback.
5. **Security-first defaults** — Better Auth (phone OTP / 2FA, DB-backed rate limits), parameterized queries, input validation, structured logs, health checks.

---

## 2. High-level component diagram

```
                         ┌─────────────────────────────┐
   Customer App (RN/Expo)│                             │ Worker App (RN/Expo)
   Workers push location │        SERVIO Backend       │
   Quotes, OTPs, chat    │                             │
─────────────────────────►  ┌───────────────────────┐  │◄────────────────────────────
                         │  │  API (NestJS)         │  │
                         │  │  REST  +  Convex sync │  │
                         │  └──────────┬────────────┘  │
                         │             │               │
                         │  ┌──────────▼────────────┐  │
                         │  │  Background Workers   │  │  (BullMQ: expiry, notify,
                         │  │  (BullMQ consumers)   │  │   payout, retry)
                         │  └──────────┬────────────┘  │
                         │             │               │
                         │  ┌──────────▼────────────┐  │
                         │  │  PostgreSQL 16        │  │__ PostGIS (geo matching)
                         │  │  + Redis 7            │  │__ cache, pub/sub, rate
                         │  └──────────┬────────────┘  │
                         │             │               
                         │  External: Google Maps, Razorpay, FCM, MSG91/SMS, S3
                         └─────────────┼───────────────┘
                                       │
                              Admin Panel (Next.js)
```

---

## 3. Request-to-rating data flow (the core sequence)

```
[Customer]                [Backend]                    [Workers]
   | create request            |                            |
   | POST /api/v1/requests----►| broadcast via Convex+push --► nearby online workers
   |                           |                            | accept (atomic claim)
   |◄---- "worker accepted" ----|◄----------------------- accept POST
   |                           | create job, ask quote      |
   |                          |                            | submit quote ₹450
   |◄---- quote ₹450 ----------|◄---------------------------|
   | approve quote             |                            |
   | provide start OTP         | generate start_otp (hash)  |
   |                           |                            | enters OTP → verified
   |◄---- JOB STARTED ---------|--- start_otp_verified ✔ ---|
   | live tracking (map) ----- | heartbeat location via REST/30s |
   |                           |                            | mark done → submit complete OTP request
   | provide complete OTP      | generate complete_otp      |
   |                           |                            | enters OTP → verified
   |◄---- JOB COMPLETED -------|----------------------------|
   | payment (online/offline)  | commission ledger          |
   | rate worker               | rating avg recalc          |
```

---

## 4. Real-time architecture

### 4.1 Convex live projection

PostgreSQL remains the transactional source of truth (auth, money, wallet, OTP,
KYC, matching authority). Convex owns only the **live read surface**:

- A database trigger (`servio_convex_sync`) fires on insert/update/delete for the
  mirrored tables and emits the committed row id with `pg_notify`.
- `ConvexSyncListener` keeps one dedicated `LISTEN` connection, coalesces ids and
  serially mirrors each committed row into Convex through the secret-guarded
  `sync.ts` mutations. Rows rolled back never notify; delivery is at-least-once
  and every upsert is idempotent, keyed by the PostgreSQL id (`legacyId`).
- `ConvexSyncService` holds the row→projection mappers and the keyset backfill
  used by `npm run convex:backfill`.
- The mirror is best-effort: if Convex is unavailable the API keeps serving REST
  and the listener retries/reconnects.

Clients authenticate to Convex with a Better Auth JWT:

1. `GET /api/auth/token` (Bearer session token) returns a short-lived ES256 JWT.
2. Convex verifies it against `GET /api/auth/jwks` using the configured
   `AUTH_JWT_ISSUER` and `AUTH_JWT_AUDIENCE=servio`.
3. Queries use `ctx.auth.getUserIdentity()`; every query scopes rows to the
   caller (own notifications, own offers, own jobs).

Client-facing Convex queries:

| Module | Query | Used by |
|---|---|---|
| `workers` | `me` | worker profile + presence |
| `offers` | `pendingForMe`, `forRequest` | worker inbox / customer request |
| `requests` | `myActive`, `get` | customer tracking |
| `jobs` | `list`, `get`, `statusOf`, `byRequest`, `workerLocation` | both apps |
| `chat` | `list`, `unreadCount` | job chat |
| `notifications` | `list`, `unreadCount` | both apps |
| `maintenance` | `cleanup` (internal cron) | ops |

REST stays authoritative for every write: accept/decline, quote, OTP, payments,
notification read state, chat send (`POST /api/v1/jobs/:id/chat`) and presence.
A live event only invalidates/merges the matching REST query — never decides a
state transition.

Deployments: `original-rook-764` is the dev deployment (`npx convex dev`) and
`tame-schnauzer-47` is production (`npx convex deploy`, then point the API's
`CONVEX_URL` and the apps' `EXPO_PUBLIC_CONVEX_URL` at it). Each deployment
needs its own `CONVEX_INTERNAL_SECRET` and `AUTH_JWT_ISSUER` / `AUTH_JWKS_URL` /
`AUTH_JWT_AUDIENCE`; run `npm run convex:backfill` once against a new
deployment.

### 4.2 Presence & location (worker side)

- Worker toggles **online / offline** through `POST /api/v1/worker/presence`.
- While online the app refreshes presence with
  `POST /api/v1/worker/heartbeat` every ~30 s (with an optional GPS fix). The
  heartbeat updates `worker_locations.updated_at`, which is mirrored to Convex.
- Online-but-stale (>90 s) or app-killed → treated offline by the PostgreSQL
  sweeper and by the Convex candidate query.

### 4.3 Matching flow (backend)

```
Request created ──► transaction writes request
        │
        ▼
find candidates:
  Convex `matching:candidates` (indexed location + skill + freshness)
  or the Haversine provider over PostgreSQL when Convex is unavailable
        │
        ▼
for each candidate: notification row + Convex live event
        │
        ▼
first worker accepts (atomic PostgreSQL row lock) ──► others get "request taken"
```

- **Double-accept protection:** PostgreSQL row lock on the request/job; only one
  accept commits. Convex fan-out is a projection of the committed outcome, so
  late subscribers converge on the same state.
- The Convex candidate provider filters to active, KYC-approved, skilled workers
  whose presence is inside the 90 s window and who have not already been offered
  the request; it returns an empty result cleanly so the fallback query runs.

### 4.4 Notifications

- **Push** — FCM tokens stored per device; typed events (request_new, quote_submitted, job_started…).
- **SMS** — for OTP + critical events (worker offline fallback, no-op while in-app).
- **Audit** — every dispatcher event logged with correlation id.

---

## 5. Job lifecycle & state machine (summary)

> Full contract in `05-api-design.md`. Simplified status graph:

```
            ┌─────────── request created ───────────┐
            │                                       │
      worker accepts                           timeout/expire
            │                                       │
      quote submitted ────► rejected ──► back to matching
            │
      quote approved
            │
      start OTP verified ────► JOB STARTED
            │
      complete OTP verified ──► JOB COMPLETED
            │
     payment + rating done ──► CLOSED
```

Cancellation at any pre-start point; post-start cancellations go through policy + admin if contested (see `05-api-design.md`).

---

## 6. Data architecture

Detailed schema: `04-database-schema.md`.

| Layer | Tech | Role |
|---|---|---|
| Primary DB | PostgreSQL 16 + PostGIS | source of truth; geo; ACID transactions (jobs, payments, commissions) |
| Cache | Redis 7 | presence, rate-limit counters, idempotency keys, request locks, short-lived caches |
| Queues | BullMQ (Redis) | delayed jobs: request expiry, quote expiry, OTP purge, notification fan-out, payout batches, retries |
| Files | S3-compatible (Cloudflare R2 / AWS S3) | avatars, KYC docs, request/job photos, invoices |
| Search (later) | PostgreSQL full-text → Typesense (when needed) | market/services search |

---

## 7. Security architecture

| Concern | Measure |
|---|---|
| Auth | **Better Auth** — phone OTP for apps, email+password + TOTP 2FA for admin; session-cookie + bearer for mobile; RBAC via a `role` field on the user; per-endpoint rate limits |
| Rate limit | Redis-backed: 100/15min general, 5/15min OTP resend, 10/15min wrong-OTP attempts |
| Input | Zod validation on all mutation paths; allow-list fields; max-length limits |
| SQL injection | Parameterized queries only, ORM/Drizzle SQL templates |
| Secrets | Env-var only via validated config; never in code; rotation policy 90 days |
| Headers | Helmet defaults; CORS allow-list (never `*` in prod) |
| Logs | Structured (Pino); no PII/passwords; correlation ids |
| Idempotency | `Idempotency-Key` on payments + accept/OTP critical writes |
| Admin | Role guard + MFA (TOTP) for admin accounts |

---

## 8. Deployable processes (MVP — no Docker)

| Process | Type | Notes |
|---|---|---|
| `api` | Node process (NestJS) on port 3000 | REST + Better Auth handler + PostgreSQL→Convex mirror; run via PM2 / systemd |
| `workers` | Node process (same `dist` build) | BullMQ consumers if Redis present; otherwise DB-sweeper cron: expiry, notify, payout, retry |
| `postgres` | Your own PostgreSQL | connection via `DATABASE_URL` env; PostGIS recommended |
| `convex` | Managed Convex deployment | live projection + reactive queries; the API mirrors committed rows into it |
| `redis` | **Optional** | skip at MVP; needed later for BullMQ and secondary-storage rate limits |
| `admin` | Future repo | separate Next.js repo later |

Monolith-first: one repo, one build (`npm run build`), two entry points (`dist/main.js` for api, `dist/workers.js` for workers). Scale = run more Node processes behind a reverse proxy (Caddy/Nginx). The Convex deployment fans out live updates, so the API stays stateless.

---

## 9. Scaling path (when needed, later)

1. Extract `matching` into its own service (marketplace core).
2. Extract `notifications` (fan-out volume).
3. `payments` service with its own ledger DB.
4. Shard requests/jobs by city when volume demands (Postgres-native partitioning first).
5. Geospatial: keep PostGIS + add Redis geo; move to dedicated geo store only if needed.
6. Read replicas for report/admin queries.

---

## 10. Open questions to confirm before build

1. Service radius default (start at 5 km? city-specific?).
2. Multi-worker "intents" (simultaneous quotes) vs single accept (MVP = single accept, first-come-first-serve — simple & safe).
3. Offline payment collection: worker settles commission via UPI link to platform wallet, or we deduct from future online earnings first? (MVP: UPI link + wallet credit.)
4. Auto-expand radius after N minutes of no acceptance (recommended: yes, +1km steps to cap).
5. Which city first (single-city soft launch recommended).

---

*Next: [`02-features.md`](02-features.md)*