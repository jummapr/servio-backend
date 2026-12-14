# SERVIO — Customer App API Guide

> **Audience:** customer mobile app (React Native / Expo). **Backend:** NestJS + Better Auth + Convex live layer.
> **Base URL:** `https://<backend>.onrender.com` (local: `http://localhost:3000`)
> **Auth for every endpoint:** `Authorization: Bearer <session-token>`
> **Money:** integer paise (₹450 = `45000`). **Errors:** `{ "error": { "code", "message" } }`

---

## Table of Contents

1. [Conventions](#1-conventions)
2. [Auth — Phone OTP](#2-auth--phone-otp-4-endpoints)
3. [Profile + Catalog](#3-profile--catalog-4-endpoints)
4. [Addresses — Saved Locations](#4-addresses-5-endpoints)
5. [Requests — Booking Flow](#5-requests-4-endpoints)
6. [Jobs — Customer Side](#6-jobs--customer-side-9-endpoints)
7. [Payments](#7-payments-3-endpoints)
8. [Chat, Notifications & Device](#8-chat-notifications--device-8-endpoints)
9. [Uploads (ImageKit Presign)](#9-uploads-1-endpoint)
10. [Live data (Convex)](#10-live-data-convex)
11. [Build Roadmap](#11-build-roadmap)
12. [Not Needed (skip these)](#12-not-needed-skip-these)

---

## 1. Conventions

| HTTP | Meaning | App action |
|------|---------|------------|
| `200`/`201` | Success | Render data |
| `400` | Bad input | Show field error |
| `401` | Missing/invalid session or wrong OTP | Re-login / retry code |
| `403` | Blocked account | Contact-support screen |
| `404` | Not found / not yours | Refresh, go back |
| `409` | State conflict / feature off | Show reason, refresh |
| `422` | Semantic violation | Show message |
| `429` | Rate limited | Cooldown timer |

> Any `401` on Bearer calls → clear token → login screen.

---

## 2. Auth — Phone OTP (4 endpoints)

Same login as the worker app. Real SMS via Twilio. Limits: **5 sends / 10 min**, **10 verifies / 10 min** → `429`.

### 2.1 Send OTP

```http
POST /api/auth/phone-number/send-otp
Content-Type: application/json
```

```json
{ "phoneNumber": "+919876543210" }
```

| Response | Body |
|----------|------|
| `200` | `{ "status": true }` → SMS: `Your SERVIO verification code is 482913…` |
| `400` | `{ "error": { "code": "VALIDATION_ERROR", "message": "Invalid phone number" } }` |
| `429` | `{ "error": { "code": "RATE_LIMITED", "message": "Too many OTP sends" } }` |

### 2.2 Verify OTP (login / signup)

```http
POST /api/auth/phone-number/verify
Content-Type: application/json
```

```json
{ "phoneNumber": "+919876543210", "code": "482913" }
```

```jsonc
// 200 — first verify auto-creates role=customer
{
  "token": "sess_abc123…",          // ← SAVE (keychain/keystore), use as Bearer
  "user": {
    "id": "usr_…", "name": "+919876543210",
    "email": "temp-919876543210@servio.in",
    "role": "customer", "status": "active",
    "avatarUrl": null, "language": "en"
  },
  "session": { "id": "…", "userId": "…", "expiresAt": "…" }
}
// 401 — { "error": { "code": "UNAUTHORIZED", "message": "Wrong OTP" } }
```

### 2.3 Get session (app-start gate)

```http
GET /api/auth/get-session
Authorization: Bearer <token>
```

```jsonc
// 200 logged in
{ "session": { "id": "…", "expiresAt": "…" }, "user": { "id": "…", "role": "customer", "status": "active" } }
// 200 logged out → { "session": null, "user": null }
```

### 2.4 Sign out

```http
POST /api/auth/sign-out
Authorization: Bearer <token>
```

→ `200` → wipe token + Convex session → login screen.

---

## 3. Profile + Catalog (4 endpoints)

### 3.1 Get my profile

```http
GET /api/v1/users/me
Authorization: Bearer <token>
```

```json
// 200
{
  "id": "usr_…", "name": "+919876543210",
  "email": "temp-919876543210@servio.in",
  "role": "customer", "status": "active",
  "avatarUrl": null, "language": "en"
}
```

### 3.2 Update my profile

```http
PATCH /api/v1/users/me
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{ "name": "Priya Sharma", "language": "hi" }
```

| Field | Rule |
|-------|------|
| `name` | non-empty string |
| `avatarUrl` | key from §9 presign (`avatar`) |
| `language` | `en` \| `hi` |

→ `200` updated user. `400` nothing editable / bad value.

### 3.3 List services (home screen, public)

```http
GET /api/v1/services
```

```json
// 200 — active only, ordered by name
[
  {
    "id": "9f2c…", "name": "Plumbing", "slug": "plumbing",
    "iconUrl": null, "description": "Taps, pipes, leaks",
    "category": "home-services",
    "commissionPct": 10, "isActive": true
  }
]
```

### 3.4 Service detail + booking form (wizard)

```http
GET /api/v1/services/:id
```

```json
// 200 — render this as the dynamic booking form
{
  "id": "sl2f…", "name": "AC Repair", "slug": "ac-repair",
  "questions": [
    { "id": "q1…", "question": "AC brand?", "inputType": "select",
      "options": ["Voltas", "Daikin", "LG"], "required": true, "sortOrder": 0 }
  ]
}
// 404 — { "error": { "code": "NOT_FOUND", "message": "Service not found" } }
```

`inputType`: `text` | `select` | `number` | `photo`. Answers feed §5.1 (`required` questions must be answered; `select` must match an option).

---

## 4. Addresses (5 endpoints)

Owner-scoped address book. Default address first, then newest.

### 4.1 List my addresses

```http
GET /api/v1/addresses
Authorization: Bearer <token>
```

```json
// 200
[{
  "id": "…", "label": "home", "line1": "12, MG Road", "line2": null,
  "city": "Bengaluru", "pincode": "560001",
  "lat": 12.9716, "lng": 77.5946, "isDefault": true
}]
```

### 4.2 Create an address

```http
POST /api/v1/addresses
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{
  "label": "home", "line1": "12, MG Road", "line2": "Near park",
  "city": "Bengaluru", "pincode": "560001",
  "lat": 12.9716, "lng": 77.5946, "isDefault": true
}
```

| Field | Rule |
|-------|------|
| `label` | `home` \| `office` \| `other` (default `home`) |
| `line1` | 1–200 chars, **required** |
| `line2` | ≤ 200 chars, optional |
| `city` | 1–80 chars, **required** |
| `pincode` | exactly 6 digits, **required** |
| `lat` + `lng` | must come **as a pair** (map pin); omit both to geocode from text (needs `GOOGLE_MAPS_API_KEY`) |
| `isDefault` | `true` clears the previous default (one per user) |

→ `201` address row. `400` bad pincode / missing line1/city. `422` no coords + geocoding unavailable.

### 4.3 Get one address

```http
GET /api/v1/addresses/:id
Authorization: Bearer <token>
```

→ `200` address row. `404` not found / not yours.

### 4.4 Update an address

```http
PATCH /api/v1/addresses/:id
Authorization: Bearer <token>
Content-Type: application/json
```

Any subset, e.g. `{ "label": "office" }` (coords kept) or `{ "line1": "…", "lat": .., "lng": .. }`.
→ `200` updated row. `404` / `422` (geocode failed).

### 4.5 Delete an address

```http
DELETE /api/v1/addresses/:id
Authorization: Bearer <token>
```

→ `200 { "ok": true }`. `404` not found.

---

## 5. Requests (4 endpoints)

Booking lifecycle: `searching` → `accepted` (worker wins) | `expired` (30-min TTL) | `cancelled`.

### 5.1 Create a request (starts matching)

```http
POST /api/v1/requests
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{
  "serviceId": "9f2c…",
  "title": "Bathroom tap leaking",
  "description": "Kitchen tap drips continuously",
  "photos": ["request/<uid>/x.jpg"],
  "answers": { "q1…": "single" },
  "addressId": "addr-uuid"
}
```

| Field | Rule |
|-------|------|
| `serviceId` | UUID, **required** |
| `title` | 1–120 chars, **required** |
| `description` | ≤ 2000 chars, optional |
| `photos` | ≤ 10 keys from §9 (`request_photo`) |
| `answers` | `{ questionId: "answer" }`, ≤ 200 keys, ≤ 1000 chars each — validated against §3.4 |
| location | **either** `addressId` (saved, lat/lng ignored) **or** `lat`+`lng` pair (**required** if no `addressId`) |

```jsonc
// 201 — matching fires as a background saga (never blocks this response)
{ "id": "req…", "status": "searching", /* …request row… */ "offers": [] }
// 400 — bad wizard answers / missing coords / invalid service
// 409 — requests_enabled feature flag is off (show "bookings paused")
```

→ Go to tracking screen → subscribe to `requests.myActive` / `requests.get` (§10).

### 5.2 My request history

```http
GET /api/v1/requests?status=searching&page=1&limit=20
Authorization: Bearer <token>
```

| Query | Rule |
|-------|------|
| `status` | `searching` \| `accepted` \| `expired` \| `cancelled` |
| `page` / `limit` | default 1 / 20, limit clamped 1–100 |

```json
// 200
{
  "data": [{ "id": "req…", "status": "searching" }],
  "pagination": { "page": 1, "limit": 20, "total": 42, "totalPages": 3, "hasNext": true }
}
```

### 5.3 Get one request (tracking screen)

```http
GET /api/v1/requests/:id
Authorization: Bearer <token>
```

```json
// 200 — owner only
{ "id": "req…", "status": "searching",
  "offers": [{ "workerId": "w…", "status": "sent" }] }
// 404 — not found / not yours
```

Subscribe to `requests.get` (searching) and `jobs.byRequest` (§10) while on the tracking screen. When a worker accepts → `accepted` → a **job** exists → switch to job tracking (§6.2). REST polling on focus is the fallback.

### 5.4 Cancel a request (pre-match only)

```http
PATCH /api/v1/requests/:id
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{ "reason": "Found someone else" }
```

(`reason` ≤ 40 chars, optional.)
→ `200 { "id": "req…", "status": "cancelled" }`. `409` already accepted/expired/cancelled — after accept, use §6.7 instead.

---

## 6. Jobs — Customer Side (9 endpoints)

Lifecycle: `quote_pending` → `quote_submitted` → (you approve) → `quote_approved` → (reveal start OTP) → `start_pending` → worker enters → `in_progress` → worker done → `completion_pending` → (reveal complete OTP) → worker enters → `completed` → pay → rate.

### 6.1 My job history

```http
GET /api/v1/jobs?status=completed
Authorization: Bearer <token>
```

`status`: `quote_pending, quote_submitted, quote_approved, start_pending, in_progress, completion_pending, completed, cancelled, cancelled_after_start, disputed`.
→ `200 [job rows]` newest first, max 100.

### 6.2 Get one job (tracking screen)

```http
GET /api/v1/jobs/:id
Authorization: Bearer <token>
```

→ `200` job + `timeline` (immutable status events) + `evidence` + `rating` (null until rated). `404` not a participant.

### 6.3 Approve the worker's quote

```http
POST /api/v1/jobs/:id/quote/approve
Authorization: Bearer <token>
```

→ `200` job (`quote_approved`). Worker is notified. `409` bad state (only from `quote_submitted`).

### 6.4 Reject the quote (back to searching)

```http
POST /api/v1/jobs/:id/quote/reject
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{ "reason": "Too expensive" }
```

→ `200 { "id": "job…", "status": "cancelled" }` (request returns to `searching`, worker freed, re-broadcast to others). `409` bad state.

### 6.5 Reveal the start OTP (you show it to the worker)

```http
POST /api/v1/jobs/:id/start-otp/reveal
Authorization: Bearer <token>
```

```json
// 200 — first call generates (quote_approved → start_pending), 5-min TTL
{ "otp": "482913", "expiresInSeconds": 300 }
```

Re-calling while `start_pending` returns the **same** code until expiry, then regenerates. You also get it by **SMS** automatically. Read it out / show it — the worker types it into their app.
`409` wrong status.

### 6.6 Reveal the completion OTP (after worker taps Done)

```http
POST /api/v1/jobs/:id/complete-otp/reveal
Authorization: Bearer <token>
```

```json
// 200 — only in completion_pending, 5-min TTL
{ "otp": "918273", "expiresInSeconds": 300 }
```

`409` not pending / expired (ask worker to tap Done again to regenerate).

### 6.7 Cancel a job (before start only)

```http
POST /api/v1/jobs/:id/cancel
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{ "reason": "Changed my mind" }
```

→ `200 { "id": "job…", "status": "cancelled" }`. Post-start cancels are **admin-only**. `409` already started.

### 6.8 Rate the worker (once, after completion)

```http
POST /api/v1/jobs/:id/rating
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{ "stars": 5, "tags": ["punctual", "neat"], "comment": "Great work!" }
```

| Field | Rule |
|-------|------|
| `stars` | 1–5, **required** |
| `tags` | ≤ 10, ≤ 40 chars each |
| `comment` | ≤ 2000 chars |

→ `201 { "id": "job…", "rated": true, "stars": 5 }`. `409` not completed / already rated.

### 6.9 Add evidence

```http
POST /api/v1/jobs/:id/evidence
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{ "kind": "photo", "objectKey": "<key from §9, kind=request_photo>" }
```

```json
{ "kind": "note", "note": "Tap still drips after fix." }
```

> Only `in_progress` / `completed` → `201` row, else `409`. Shown in job detail + admin deep view.

---

## 7. Payments (3 endpoints)

Completed jobs only. Online = Razorpay checkout (order → pay in SDK → webhook captures). Cash/direct-UPI = offline marker (commission becomes worker dues).

### 7.1 Create online payment (Razorpay order)

```http
POST /api/v1/jobs/:id/payment/online
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{ "idempotencyKey": "pay-job-abc-1" }
```

```json
// 201
{
  "paymentId": "pay…", "status": "pending",
  "gatewayOrderId": "order_…", "razorpayOrderId": "order_…",
  "amountPaisa": 45000
}
// 409 — not completed / already paid / payments_enabled off
// 422 — job has no payable amount
```

→ Open Razorpay checkout with `razorpayOrderId` + `amountPaisa`. Capture happens via the **verified webhook** (server-side) — poll job/payment status after checkout.
(`idempotencyKey`: duplicate within 24 h returns the cached result — pass one per pay tap.)

### 7.2 Confirm online payment (demo gateway only)

```http
POST /api/v1/jobs/:id/payment/online/confirm
Authorization: Bearer <token>
```

→ `200 { "paymentId": "pay…", "status": "paid", "idempotent": false }`.
Simulated checkout for installs **without** `RAZORPAY_*` keys. With real Razorpay configured, the webhook captures instead — **don't call this in production**.

### 7.3 Mark paid offline (cash / direct UPI)

```http
POST /api/v1/jobs/:id/payment/offline-marker
Authorization: Bearer <token>
```

```json
// 200
{ "id": "pay…", "status": "paid", "method": "offline", "duesPaisa": 4500 }
```

> `duesPaisa` = commission parked on the worker (they must clear it before accepting new jobs). `409` not completed.

---

## 8. Chat, Notifications & Device (8 endpoints)

Identical surface to the worker app (shared controllers).

### 8.1 Chat history (per job, participant only)

```http
GET /api/v1/jobs/:id/chat?limit=100
Authorization: Bearer <token>
```

```json
// 200
[{ "id": "…", "jobId": "…", "senderId": "usr_…", "text": "On my way", "createdAt": "…" }]
```

Live send/receive: `POST /api/v1/jobs/:id/chat` persists the message, and the job's Convex chat feed (§10) appends it — REST is history + offline fallback.

### 8.2 Chat unread count

```http
GET /api/v1/jobs/:id/chat/unread
Authorization: Bearer <token>
```

→ `200 { "unread": 2 }`.

### 8.3 Mark chat read

```http
POST /api/v1/jobs/:id/chat/read
Authorization: Bearer <token>
```

→ `200` (marks worker's messages read).

### 8.4 List notifications

```http
GET /api/v1/notifications?limit=50
Authorization: Bearer <token>
```

```json
// 200, newest first (also live via the Convex notification feed)
[{
  "id": "…", "type": "worker_accepted",
  "title": "A worker accepted your request", "body": "…",
  "data": { "jobId": "…" },
  "readAt": null, "createdAt": "…"
}]
```

Key `type` values for the customer: `worker_accepted` · `quote_submitted` · `job_started` · `job_completed` · `payment_received` · `request_expired` · `job_otp_ready` · `job_completion_otp`.

### 8.5 Unread count

```http
GET /api/v1/notifications/unread-count
Authorization: Bearer <token>
```

→ `200 { "unread": 3 }` (badge).

### 8.6 Mark notifications read

```http
PATCH /api/v1/notifications/read
PATCH /api/v1/notifications/read/:id
Authorization: Bearer <token>
```

→ `200 { "read": 5 }` / `200 { "read": 1 }`.

### 8.7 Register device (FCM push — call on login + token refresh)

```http
POST /api/v1/devices
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{ "platform": "android", "fcmToken": "fcm:…", "appVersion": "1.0.0" }
```

| Field | Rule |
|-------|------|
| `platform` | `android` \| `ios` |
| `fcmToken` | 10–500 chars |
| `appVersion` | ≤ 20 chars, optional |

→ `200` device row (upsert — safe to re-call).

---

## 9. Uploads (1 endpoint)

### 9.1 Get an ImageKit upload bundle

```http
POST /api/v1/uploads/presign
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{ "kind": "request_photo", "fileName": "leak.jpg", "contentType": "image/jpeg", "sizeBytes": 245760 }
```

| `kind` | Use | Max |
|--------|-----|-----|
| `avatar` | profile photo (§3.2) | 5 MB |
| `request_photo` | booking photos (§5.1) + job evidence (§6.9) | 5 MB |
| `kyc_document` / `job_evidence` | worker-side, ignore | 10 MB |

`.jpg`/`.jpeg` only.

```json
// 201 — POST bytes to upload.url within 15 min, then use key
{
  "key": "/request/3f2k…/a1b2c3d4.jpg",
  "upload": {
    "url": "https://upload.imagekit.io/api/v1/files/upload",
    "publicKey": "public_xxx", "token": "6f1b…",
    "expire": 1735862399, "signature": "2c5d…",
    "fileName": "a1b2c3d4.jpg", "folder": "/request/3f2k…",
    "useUniqueFileName": "true"
  },
  "contentType": "image/jpeg",
  "expiresInSeconds": 900
}
// 422 — storage unconfigured / bad kind, name, type or size
```

---

## 10. Live data (Convex)

The customer app subscribes to a read-only Convex projection of PostgreSQL.
Writes always go through REST; Convex only tells the UI that a committed row
changed.

### 10.1 Setup

```ts
// 1. Mint a short-lived Convex JWT from the Better Auth session.
const { token } = await fetch(`${API_URL}/api/auth/token`, {
  headers: { Authorization: `Bearer ${sessionToken}` },
}).then((r) => r.json());

// 2. Give it to the Convex client (the app re-mints every ~14 min).
const client = new ConvexReactClient(process.env.EXPO_PUBLIC_CONVEX_URL!);
client.setAuth(async () => token);

// 3. Subscribe with the generated api object.
const request = useQuery(api.requests.get, { requestId }, requestId ? {} : 'skip');
```

`EXPO_PUBLIC_CONVEX_URL` is the deployment URL (for example
`https://tame-schnauzer-47.convex.cloud`). When it is unset the app stays fully
functional over REST but receives no live updates.

The API and Convex URLs must belong to the **same environment**: a Convex
deployment only verifies JWTs from the API whose JWKS it was configured with.
Pairing a local API with a remote deployment fails with a `kid`/signature
error; for local-only work leave `EXPO_PUBLIC_CONVEX_URL` unset.

### 10.2 Subscriptions

| Query | Args | App action |
|---|---|---|
| `requests.myActive` | — | request tracking |
| `requests.get` | `{ requestId }` | one request (§5.3) |
| `jobs.byRequest` | `{ requestId }` | switch to the created job |
| `jobs.get` | `{ jobId }` | job screen / timeline (§6.2) |
| `jobs.statusOf` | `{ jobId }` | cheap status invalidation |
| `jobs.workerLocation` | `{ jobId }` | **live worker map pin** |
| `chat.list` | `{ jobId, limit }` | append live chat bubbles (§8) |
| `notifications.list` | `{ limit }` | route new rows by `type` (§10.4) |
| `notifications.unreadCount` | — | badge count |

TanStack Query remains the source of truth: a subscription change invalidates
the matching REST query, and the screen re-reads the canonical row. A dropped
Convex connection slows updates down, never corrupts state.

### 10.3 Writes (always REST)

| Action | Endpoint |
|---|---|
| Create / cancel request | `POST /api/v1/requests` · `PATCH /api/v1/requests/:id` |
| Approve / reject quote | `POST /api/v1/jobs/:id/quote/approve` · `/reject` |
| Reveal start / complete OTP | `POST /api/v1/jobs/:id/start-otp/reveal` · `/complete-otp/reveal` |
| Pay online / confirm offline | `POST /api/v1/jobs/:id/payment/online` · `/offline` |
| Rate the worker | `POST /api/v1/jobs/:id/rating` |
| Send chat | `POST /api/v1/jobs/:id/chat` |
| Mark chat / notification read | `POST /api/v1/jobs/:id/chat/read` · `PATCH /api/v1/notifications/read/:id` |

Never queue pay/reveal writes offline — they need live server truth.

### 10.4 Notification routing

| `type` | `data` | Action |
|--------|--------|--------|
| `worker_accepted` | `{ requestId, jobId }` | Leave request tracking → open job screen |
| `quote_submitted` | `{ jobId }` | Show approve/reject card (§6.3/§6.4) |
| `job_started` | `{ jobId }` | Show "worker on site" + live map |
| `job_completion_otp` | `{ jobId }` | Prompt to reveal closing OTP (§6.6) |
| `job_completed` | `{ jobId }` | Go to payment (§7) |
| `payment_received` | `{ jobId }` | Show rating sheet (§6.8) |
| `request_expired` | `{ requestId }` | "No workers found — widen radius / retry" |

### 10.5 Reconnect rules

- JWT expired → the provider re-mints from `/api/auth/token` and reconnects.
- Convex down → keep using REST; refresh the open request/job on screen focus.
- App foregrounded → invalidate the request, job and notification roots.

---

## 11. Build Roadmap

| Phase | Screens | Endpoints | Exit criteria |
|-------|---------|-----------|---------------|
| **1. Auth shell** | OTP → verify → splash gate | §2 + §3.1 | Token stored, `get-session` gates, 429 cooldown |
| **2. Home + booking** | Services → detail/wizard form → address pick → confirm | §3.3, §3.4, §4, §5.1, §9 | Request created, wizard validation mirrors server |
| **3. Request tracking** | Searching → accepted/expired | §5.3 + `requests.get` + `jobs.byRequest` | Accepted → job screen; expired → retry sheet; cancel works pre-match |
| **4. Job execution** | Quote card → OTP reveal → live map → done → OTP reveal → close | §6.1–§6.7 + `jobs.get` + `jobs.workerLocation` + chat §8.1–8.3 | Both OTP reveals + countdowns + live map pin |
| **5. Pay + rate** | Checkout choice → Razorpay / cash → rating | §7 + §6.8 | Paid receipt; rating once |
| **6. History + profile** | Requests, jobs, addresses, profile | §5.2, §6.1, §4, §3.2 | Pagination works; address CRUD |
| **7. Comms** | Notifications, push | §8.4–8.7 + Convex subscriptions + FCM | Badges, background push, deep-link to job |
| **8. Hardening** | Offline, refresh, uploads | all | No pay/reveal offline; photo compress pre-presign; polling fallback |

---

## 12. Not Needed (skip these)

- Everything under `/api/v1/admin/*` — dashboard only (`403` for customers).
- Worker endpoints (`/api/v1/worker/*`, `/api/v1/wallet`, `/api/v1/payouts`, offer accept/decline, quote submit, OTP verify, `markDone`) — worker app only.
- `POST /api/v1/jobs/:id/payment/online/confirm` — demo-gateway shortcut; with real Razorpay the webhook captures instead.
- `POST /api/v1/webhooks/razorpay` — called by Razorpay, never by the app.
- `POST /api/v1/worker/*` — worker only. The customer app only **reads** live worker location through `jobs.workerLocation`.

---

*Generated from backend controllers: `requests.controller` · `customer-jobs.controller` · `customer-payments.controller` · `addresses.controller` · `users.controller` · `catalog.controller` · `chat.controller` · `notifications.controller` · `devices.controller` · `uploads.controller` · Convex `convex/*.ts` + `docs/better-auth.json`. Full interactive reference: `https://<backend>/api-docs`.*
