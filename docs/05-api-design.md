# SERVIO — API Design & Conventions (v0.2 · Better Auth)

> REST (JSON) + Convex live subscriptions. **Authentication is Better Auth** — mounted at `/api/auth/...` — plus our business endpoints under `/api/v1/...`. The future mobile apps and admin UI consume the same API; the backend exposes admin endpoints now so the admin repo can be built later against a stable contract.

---

## 1. Conventions

### Errors
```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Invalid input data",
    "details": [{ "field": "email", "message": "Invalid format", "value": "bad" }]
  }
}
```

| HTTP | Meaning |
|---|---|
| 400 | Invalid input / validation |
| 401 | Missing/invalid session or bearer token |
| 403 | Authenticated, insufficient role |
| 404 | Resource not found |
| 409 | Conflict (state machine rejects transition, duplicate quote, etc.) |
| 422 | Unprocessable (semantic violation — quote out of band) |
| 429 | Rate limited |

### Pagination
`GET /api/v1/requests?page=2&limit=20` → `data[]` + `pagination {page, limit, total, totalPages, hasNext}`.

### Idempotency
Writes that create side effects (accept, quote, OTP submit, payment) accept `Idempotency-Key`. Duplicate within 24h returns the cached original response.

### Errors never leak internals
Prod → generic 500 + Sentry; non-prod shows `message`.

---

## 2. Authentication (Better Auth)

### Mount (NestJS)
```ts
import { toNodeHandler } from "better-auth/node";
app.all("/api/auth/*", toNodeHandler(auth));
```

### Endpoints Better Auth provides (subset)
| Endpoint | Purpose |
|---|---|
| `POST /api/auth/phone-number/send-otp` | phone OTP send → customers and workers |
| `POST /api/auth/phone-number/verify` | phone OTP verify → session |
| `POST /api/auth/sign-in/email` `POST /api/auth/sign-up/email` | admin credentials |
| `POST /api/auth/email-verification/*` | email verification (admin) |
| `POST /api/auth/forgot-password/*` `POST /api/auth/reset-password` | admin |
| `GET /api/auth/get-session` | session (web/admin) |
| `POST /api/auth/sign-out` | logout |
| two-factor (`totp/...`) | enable/verify TOTP (admin) |

### How clients authenticate
- **Web / admin (later repo):** Better Auth session cookie (HttpOnly, Secure, SameSite) — use `useSession()` from `better-auth/react` or `auth.api.getSession({ headers })` server-side.
- **Mobile apps (later repos):** `Authorization: Bearer <token>` — Better Auth supports bearer for native clients (`@better-auth/expo` on the client side).
- **Roles:** `role` field on the user → NestJS guards (`@Roles('admin')`) or middleware that reads the session/token and mappings permissions.

### Security defaults (per better-auth-security skill)
- `rateLimit.storage: "database"` (no Redis at MVP); per-endpoint tighten: `/api/auth/phone-number/send-otp` 5/10min, verify 10/10min.
- CSRF/origin checks **kept on**; `trustedOrigins` for future app origins; `useSecureCookies: true` in prod.
- `databaseHooks` on session create/delete + account link → audit log rows.

---

## 3. Customer API surface

```
GET    /api/v1/services                     → catalog (cached)
GET    /api/v1/services/:id                → detail + questions
GET    /api/v1/search/suggestions?q=        → matching services + top 5 pros
GET    /api/v1/search/results?q=&page=      → best service + paginated pros
POST   /api/v1/requests                    → create request (triggers matching)
GET    /api/v1/requests?status=&page=
GET    /api/v1/requests/:id                → request + offers + match status
PATCH  /api/v1/requests/:id                → cancel (pre-match)
POST   /api/v1/jobs/:id/quote/approve      → approve worker quote
POST   /api/v1/jobs/:id/quote/reject       → { reason }
GET    /api/v1/jobs/:id                    → full job state + timeline
GET    /api/v1/jobs/:id/live               → worker location (poll)
POST   /api/v1/jobs/:id/start-otp/reveal   → shows the start OTP (customer side)
POST   /api/v1/jobs/:id/complete-otp/reveal
POST   /api/v1/jobs/:id/payment/online     → create Razorpay order (idempotent)
POST   /api/v1/jobs/:id/payment/offline-marker  → declare "paid cash/UPI direct"
POST   /api/v1/jobs/:id/rating             → { stars, tags, review }
GET    /api/v1/jobs                        → history list
GET/POST/PATCH/DELETE /api/v1/addresses[/:id]
GET    /api/v1/me                          → notifications, wallet
```

---

## 4. Worker API surface

```
POST   /api/v1/worker/register             → profile + skills (KYC docs upload separate)
GET    /api/v1/worker/me                   → status, kyc, presence, wallet
PATCH  /api/v1/worker/me
POST   /api/v1/worker/kyc-document         → multipart upload (presigned S3 → attach key)
POST   /api/v1/worker/presence             → { online: true }  (starts the location loop)
POST   /api/v1/worker/heartbeat            → refresh presence (+ optional { lat, lng })
GET    /api/v1/worker/requests             → incoming offers
POST   /api/v1/worker/requests/:offerId/accept
POST   /api/v1/worker/requests/:offerId/decline
POST   /api/v1/jobs/:id/quote              → { amount_paisa, note, duration_min }
POST   /api/v1/jobs/:id/start-otp/verify   → { otp } (worker enters customer's OTP)
POST   /api/v1/jobs/:id/done               → marks finishing (triggers completion OTP)
POST   /api/v1/jobs/:id/complete-otp/verify → { otp, materials_paisa? }
POST   /api/v1/jobs/:id/set-payment        → confirm how paid
GET    /api/v1/worker/jobs?status=
POST   /api/v1/worker/feedback             → behaviour flag (private)
GET    /api/v1/wallet                       → balance, ledger
POST   /api/v1/payouts                     → { amount }
POST   /api/v1/worker/dues/clear           → creates UPI link to clear commission dues
```

---

## 5. Admin API surface (backend exposes now; UI later)

```
POST   /api/v1/admin/auth/mfa-totp-verify → TOTP challenge on login (Better Auth 2FA)
GET    /api/v1/admin/workers?kyc=approved  → directory + KYC queue
POST   /api/v1/admin/workers/:id/kyc       → { action: approve|reject, reason }
PATCH  /api/v1/admin/workers/:id/status
GET    /api/v1/admin/jobs?status=…&city=…
GET    /api/v1/admin/jobs/:id              → deep view (timeline, evidence)
POST   /api/v1/admin/jobs/:id/action       → cancel / adjust / refund / note
GET    /api/v1/admin/transactions?type=
GET    /api/v1/admin/payouts?status=       → batch approve
POST   /api/v1/admin/payouts/:id/approve | /reject
POST   /api/v1/admin/notifications/broadcast  { audience, template }
PATCH  /api/v1/admin/services/:id
GET    /api/v1/admin/metrics/dashboard
GET    /api/v1/admin/reports/:type?from=&to=&format=csv
GET    /api/v1/admin/audit-logs
```

---

## 6. Live data (Convex)

The live layer is a read-only projection of committed PostgreSQL rows. Clients
authenticate to Convex with the Better Auth JWT from `GET /api/auth/token`
(see §2), then subscribe to queries. Writes always go through REST.

### 6.1 Client subscriptions

| Query | Args | Returns |
|---|---|---|
| `workers.me` | — | worker profile + current location |
| `offers.pendingForMe` | — | the worker's open offer inbox |
| `offers.forRequest` | `{ requestId }` | offer progress for a customer's request |
| `requests.myActive` | — | the customer's active request |
| `requests.get` | `{ requestId }` | one request, scoped to a participant |
| `jobs.list` | `{ status?, role? }` | the caller's jobs |
| `jobs.get` | `{ jobId }` | one job + status timeline |
| `jobs.statusOf` | `{ jobId }` | lightweight status/updatedAt |
| `jobs.byRequest` | `{ requestId }` | job created from a request |
| `jobs.workerLocation` | `{ jobId }` | worker pin for the customer's map |
| `chat.list` | `{ jobId, limit? }` | newest messages (ascending on the wire) |
| `chat.unreadCount` | `{ jobId }` | unread count for the caller |
| `notifications.list` | `{ limit? }` | newest notifications |
| `notifications.unreadCount` | — | badge count |

Queries reject unauthenticated callers and only return rows the caller
participates in. `matching.candidates` is backend-only (secret-guarded).

### 6.2 Writes that feed the live view

| Action | REST endpoint |
|---|---|
| Accept / decline an offer | `POST /api/v1/worker/offers/:id/accept` · `/decline` |
| Worker presence | `POST /api/v1/worker/presence` |
| Presence heartbeat / GPS | `POST /api/v1/worker/heartbeat` |
| Send chat | `POST /api/v1/jobs/:id/chat` |
| Mark chat read | `POST /api/v1/jobs/:id/chat/read` |
| Mark notification read | `PATCH /api/v1/notifications/read/:id` |
| All job transitions | quote, OTP, payment, rating endpoints (§3–§4) |

Every write commits in PostgreSQL first; the trigger listener mirrors it to
Convex. Push (+ SMS fallback) remains the always-on path for offline clients.

---

## 7. Job state machine (authoritative — unchanged)

| State | Meaning |
|---|---|
| `quote_pending` | worker accepted; waiting worker quote |
| `quote_approved` | customer approved the ₹ amount |
| `start_pending` | start OTP waiting |
| `in_progress` | start OTP verified; worker on-site |
| `completion_pending` | worker done; completion OTP waiting |
| `completed` | completion OTP verified → payment + rating |
| `cancelled` | before start |
| `cancelled_after_start` | contested (admin) |
| `disputed` | customer issue after done |

```
request created → [searching]
  searching ──worker accept──> quote_pending
  searching ──timeout───────> expired (cancelled)
quote_pending ──quote submit──> waiting customer decision
              ──customer reject──> back to searching
              ──quote timeout (10m)──> cancelled
quote_approved ──start OTP verify──> in_progress
in_progress ──worker done + complete OTP verify──> completed
completed ──payment + rating──> closed
any(pre-start) ──cancel──> cancelled
```

**Side rules:**
- Every transition writes `job_status_events` (immutable audit).
- Only the allowed actor may transition (workers verify start OTP, customers see it).
- Concurrent-transition protection: DB row lock (`SELECT ... FOR UPDATE` on job) — no Redis needed at MVP.
- OTPs: 6-digit, hashed at rest, 5-min TTL, max 3 verify attempts.
- Quote: paise > 0.

---

## 8. Payment sequence (online)

```
customer POST /jobs/:id/payment/online
   → server creates Razorpay Order (amount=quote, idempotency guard)
   → customer.pay (UPI/card…)
   → Razorpay webhook → verify signature → paid:
     commission computed & deducted, ledger rows, worker wallet credit
   → notify both (Convex live + push)
```

Fault-tolerance: webhook retries (Razorpay auto) + a periodic reconciliation sweeper; "payment pending" state with retry button.

**Payment-method order in UI:** Online (UPI first) · offline (sets commission pending; worker clears dues via UPI link before next accept).

---

## 9. Contract-testing focus
Once the contract stabilizes, add consumer-driven contract tests (Pact-style) for jobs ↔ payments module boundaries — catches breaking changes before mobile apps ship.

---

*Next: [`06-backend-tasks.md`](06-backend-tasks.md)*