# SERVIO — Backend Tasks (granular plan · revised)

> Backend-only repo. **No Docker, no monorepo, no Testcontainers.** Your PostgreSQL is reachable via `DATABASE_URL`; tests use a second DB via `TEST_DATABASE_URL`. Auth = **Better Auth**. Jobs run in-process (sweeper) at MVP.
>
> **Legend:** Effort XS (<2h) · S (0.5–2d) · M (2–5d) · L (5–10d). `Dep` = prerequisite task. Order within a phase matters; test as you go.

---

## Phase 0 — Foundations

| ID | Task | Deliverable | Effort | Depends |
|---|---|---|---|---|
| F01 | Repo scaffold: NestJS app in `backend/` (this repo), strict TS, ESLint+Prettier, `.gitignore`, `.env.example`, README | clean codebase | S | — |
| F02 | Config module: Zod-validated env (`DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, ...) + Pino structured logging + pino-http request logs | config + logs | M | F01 |
| F03 | Health checks: `/health/liveness`, `/health/readiness` (DB ping) | probes | S | F02 |
| F04 | Error umbrella: `AppError` hierarchy + global handler + async wrapper | consistent errors | S | F02 |
| F05 | Graceful shutdown: drain HTTP + close pg pool on SIGTERM | clean stop | S | F02 |
| F06 | Drizzle wiring: `drizzle.config.ts`, `pg` pool from `DATABASE_URL`, service module | db layer | M | F02 |
| F07 | CI (optional but recommended): GitHub Actions lint + unit + integration; runs without Docker | green pipeline | S | F01 |
| F08 | Migration smoke test: apply migrations to fresh `TEST_DATABASE_URL`-backed schema in test setup | trust in migrates | S | F06 |

**Exit criteria P0:** `npm run dev` boots with DB connected; both probes 200; one intentional failure fails CI.

---

## Phase 1 — Better Auth + Roles (was "Auth & Users")

| ID | Task | Deliverable | Effort | Depends |
|---|---|---|---|---|
| U01 | Install `better-auth` + `@better-auth/cli`; generate auth schema (`src/db/auth-schema.ts`); add `user.additionalFields` (`role`, `status`, `avatarUrl`, `language`) | auth schema | M | F06 |
| U02 | `auth.ts` init: `drizzleAdapter(db, { provider: "pg" })`, `phoneNumber` plugin + `sendOTP` hook → MSG91/Twilio, `twoFactor` plugin, `rateLimit.storage: "database"`, secure cookie defaults, `trustedOrigins` | running auth | M | U01 |
| U03 | Mount Better Auth at `/api/auth/*` via `toNodeHandler`; verify `GET /api/auth/get-session` | mount | S | U02 |
| U04 | Audience plugin/no — add role-aware profile endpoints: `GET/PATCH /api/v1/users/me` | profile API | S | U03 |
| U05 | NestJS guards: `AuthGuard` (reads BA session or bearer) + `RolesGuard` + `@Roles()` decorator; admin role via `additionalFields.role` | RBAC layer | S | U02 |
| U06 | Addressbook CRUD + Google geocode → `geom` (PostGIS if available) | addresses | M | U05 |
| U07 | File upload: presigned S3/R2 URL → key; image validation (for avatars, KYC, photos) | upload | S | F06 |
| U08 | Audit hooks: `databaseHooks` on session create/delete + account link → `audit_log` rows | audit | S | U02 |
| U09 | Auth integration tests: OTP send/verify, session, RBAC; rate-limit unit tests | green tests | M | U03, F08 |

**P1 done when:** OTP → session → guarded `/users/me` works; 2FA setup runs for admins; tests green against `TEST_DATABASE_URL`.

---

## Phase 2 — Catalog & Requests (demand side)

| ID | Task | Deliverable | Effort | Depends |
|---|---|---|---|---|
| R01 | Services CRUD (admin): schema, seed 10 categories, admin-guarded endpoints | catalog | S | U05 |
| R02 | Request wizard: `service_questions` CRUD + dynamic form render contract | wizard | S | R01 |
| R03 | Request create: photos → presigned upload → keys; validate wizard answers; status `searching` | `POST /requests` | M | U06, U07, R02 |
| R04 | Request list/status/filters + pagination | list | S | R03 |
| R05 | Request cancellation (pre-match) + reasons | cancel | XS | R03 |
| R06 | Request expiry + radius expansion: sweeper service (poll every 30s) marks expired / bumps `radius_km` | resilience | M | R03, F05 |
| R07 | `CandidateProvider` interface + PostGIS (or haversine fallback) candidate query; rating-weighted sort | matching core | M | R01, W03 |
| R08 | Broadcast: persist offers + push/Convex fan-out to top N candidates | fan-out | M | R07, RT01–RT04 (see P6) |
| R09 | Accept/decline: single-winner via DB row lock on request (`SELECT … FOR UPDATE`), idempotent; notify win/lose | accept path | M | R08 |
| R10 | No-match path: after cap, auto-cancel + notify customer | graceful dead-end | S | R06 |

**Phase 2 exit:** manual demo — create request → candidates get offers → one accept wins (integration suite covers double-accept).

---

## Phase 3 — Worker onboarding & KYC (backend API)

| ID | Task | Deliverable | Effort | Depends |
|---|---|---|---|---|
| W01 | `worker` schema + `POST /api/v1/worker/register` (profile + skills from `services`) | worker profile | M | R01, U05 |
| W02 | KYC document upload (aadhaar f/b, face, PAN) via presigned S3; status `pending` | KYC submit | M | U07, W01 |
| W03 | `worker_location` + presence: online/offline toggle, `POST /worker/heartbeat` | presence | M | W01, RT (P6) |
| W04 | Worker bank details (encrypted) + `is_verified` | payout profile | S | W01 |
| W05 | Worker self-serve watches: `GET /worker/me` (status, kyc, rating, wallet) | dash data | S | W01 |
| W06 | Admin KYC queue endpoints: list pending, view docs, approve/reject with reason → `kyc_status` | KYC API | M | W02, A01 (P7 admin auth) |
| W07 | Pending-commission gating hook: `worker_due` checked on accept (share with P7/P5) | dues stub | S | W06, P07 |

---

## Phase 4 — Job lifecycle & OTP trust system

| ID | Task | Deliverable | Effort | Depends |
|---|---|---|---|---|
| J01 | Job entity on accept; state machine guards (transition map + validation) | core states | M | R09 |
| J02 | Quote submit (worker): amount + note + duration; quote expiry 10m (sweeper) | quote | M | J01 |
| J03 | Quote approve/reject (customer); reject → request back to `searching`, worker freed | response | M | J02 |
| J04 | Start OTP: generate + hash + TTL 5m + 3 attempts; customer reveal endpoint, worker verify endpoint | OTP start | M | J01 |
| J05 | Complete OTP: worker `done` → generate; worker verify → job `completed` | OTP complete | M | J04 |
| J06 | Job live view: timeline/events feed for both parties | timeline | S | J01 |
| J07 | Cancellation paths + admin ops (cancel after start → `cancelled_after_start`), refund hooks | cancel logic | M | J03, P02 |
| J08 | Rating + review + worker feedback flags; avg recalc | rating | M | J05 |
| J09 | Evidence hub: photo keys + notes attached to job at completion | evidence | S | J05 |

---

## Phase 5 — Payments, wallet & commission

| ID | Task | Deliverable | Effort | Depends |
|---|---|---|---|---|
| P01 | Razorpay client: orders API, error mapping, idempotency keys | client | M | F04 |
| P02 | Online payment lifecycle: create order → webhook verify → paid; reconcile sweeper for missed webhooks | online pay | L | P01, J05 |
| P03 | Offline marker: `set-payment {method: offline}` + record | offline | S | J05 |
| P04 | Commission engine: snapshot %, ledger rows for online/offline | commission | M | P02, P03 |
| P05 | Wallets + append-only ledger (double-entry), balance maintained via ledger only | wallets | M | P04 |
| P06 | Dues: `worker_due` rows; accept blocked when dues > 0; clear via Razorpay UPI link → ledger | anti-bypass | M | P04, R09 |
| P07 | Payouts: request → admin approve → RazorpayX transfer → ledger + notify | payout API | M | P05, W04 |
| P08 | Refunds: full/partial via gateway + ledger + wallet credit | refunds | M | P02, P05 |
| P09 | Receipt/invoice PDF (per job) + email | invoice | S | P04 |

**Risk flag:** offline-commission flow is the trickiest rule — build/test the "dues must be cleared" invariant early.

---

## Phase 6 — Real-time & messaging

| ID | Task | Deliverable | Effort | Depends |
|---|---|---|---|---|
| RT01 | Convex live projection: schema + `sync.ts` upserts, trigger installer, LISTEN/NOTIFY listener, backfill CLI | live queries | M | U05 |
| RT02 | In-app notifications: DB rows mirrored to Convex + read state | notif store | S | RT01 |
| RT03 | FCM push sender: device registry (`devices`), per-event templates | push | M | U07 |
| RT04 | SMS fallback for critical events (request_new, job OTP, expiry) | SMS | S | U02 |
| RT05 | Presence & location: online/offline + `POST /worker/heartbeat` → `worker_locations`, mirrored for live maps | live tracking | M | RT01, W03 |
| RT06 | Chat: per-job message table, REST send/history/read + Convex live feed | chat | M | RT01 |
| RT07 | Convex JWT bridge: Better Auth `jwt()` plugin, `/api/auth/token`, JWKS config, per-user query scoping | client auth | M | U02 |

> Convex fans out live updates; the API processes stay stateless. The mirror is
> at-least-once and idempotent, and REST remains authoritative for every write.

---

## Phase 7 — Admin & ops APIs (UI repo later)

| ID | Task | Deliverable | Effort | Depends |
|---|---|---|---|---|
| A01 | Admin login: email+password + Better Auth 2FA enforced for `role=admin` | admin auth | S | U02 |
| A02 | Dashboard metrics API: requests, accept%, quote-approve%, funnel, GMV, commission, avg rating | KPI API | M | R03, J01, P04 |
| A03 | KYC queue (see W06), worker/customer directory endpoints | directory | M | W06 |
| A04 | Jobs admin explorer: filters, deep view (all events + evidence), CSV export | explorer | M | J01 |
| A05 | Services admin CRUD + commission override | catalog mgmt | S | R01 |
| A06 | Broadcast composer (audience targeting) + send history | broadcast | M | RT04 |
| A07 | Transactions/payout admin: ledger view, payout queue approve/execute | finance api | M | P07 |
| A08 | Feature flags + emergency kill switches (requests, payments) | ops control | S | F02 |
| A09 | Audit log endpoints (admin actions) | audit api | S | U08 |

---

## Phase 8 — Hardening, quality & deploy (no Docker)

| ID | Task | Deliverable | Effort | Depends |
|---|---|---|---|---|
| Q01 | Test pyramid: unit (70%) + integration per module against `TEST_DATABASE_URL` | coverage | L | all |
| Q02 | Security pass: OWASP checklist, SAST (Semgrep) in CI, rate-limit audit, CORS/header hardening | lint | M | F02 |
| Q03 | Load test (k6) — matching + job flow; thresholds (p95 < 800ms) | load report | M | RT01 |
| Q04 | Observability: Sentry + OpenTelemetry traces + structured logs, alerting | alerting | M | F03 |
| Q05 | Backup & restore rehearsal + migration test + DRP | DRP | M | P0 |
| Q06 | Deploy script: PM2 ecosystem file or systemd unit (api + workers), Caddy/Nginx TLS, `.env` on server, canary steps | prod up | M | all |

---

## Sequencing summary (critical path)

```
F (foundations) → U (Better Auth) → R3/R7-R10 (requests + matching)
   → W1-W3 (worker/KYC) → J1-J9 (job + OTPs) → P1-P9 (payments/commission)
   → RT1-RT6 (real-time) → A1-A9 (admin APIs) → Q1-Q6 (harden + deploy)
```

Parallel tracks after Phase 1: admin APIs (needs A01, R01, J04), mobile app repos (separate track, later).

---

*Next: [`07-frontend-tasks.md`](07-frontend-tasks.md)*