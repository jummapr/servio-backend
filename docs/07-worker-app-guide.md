# SERVIO — Worker App API Guide

> **Audience:** worker mobile app (React Native / Expo). **Backend:** NestJS + Better Auth + Convex live layer.
> **Base URL:** `https://<backend>.onrender.com` (local: `http://localhost:3000`)
> **Auth for every endpoint:** `Authorization: Bearer <session-token>` + `Origin: workerapp://`
> **Money:** integer paise (₹450 = `45000`). **Errors:** `{ "error": { "code", "message" } }`

---

## Table of Contents

1. [Conventions](#1-conventions)
2. [Auth — Phone OTP](#2-auth--phone-otp-4-endpoints)
3. [Profile + Catalog](#3-profile--catalog-3-endpoints)
4. [Onboarding — Register, Skills, KYC, Bank](#4-onboarding-8-endpoints)
5. [Presence — Go Online](#5-presence-1-endpoint)
6. [Offers Inbox](#6-offers-inbox-3-endpoints)
7. [Jobs — Worker Side](#7-jobs--worker-side-8-endpoints)
8. [Wallet, Payouts & Dues](#8-wallet-payouts--dues-3-endpoints)
9. [Chat, Notifications & Device](#9-chat-notifications--device-8-endpoints)
10. [Uploads (ImageKit Presign)](#10-uploads-1-endpoint)
11. [Live data (Convex)](#11-live-data-convex)
12. [Build Roadmap](#12-build-roadmap)
13. [Not Needed (skip these)](#13-not-needed-skip-these)

---

## 1. Conventions

| HTTP | Meaning | App action |
|------|---------|------------|
| `200`/`201` | Success | Render data |
| `400` | Bad input | Show field error |
| `401` | Missing/invalid session or wrong OTP | Re-login / retry code |
| `403` | Blocked/suspended account | Contact-support screen |
| `404` | Not found / not yours | Refresh, go back |
| `409` | State conflict (taken, dues, bad status) | Show reason, refresh |
| `422` | Semantic violation (ceiling, no bank) | Show message |
| `429` | Rate limited | Cooldown timer |

> All `401` on Bearer calls → clear token → login screen.

---

## 2. Auth — Phone OTP (4 endpoints)

Real SMS via Twilio. Limits: **5 sends / 10 min**, **10 verifies / 10 min** → `429`.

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
| `200` | `{ "status": true }` → SMS arrives: `Your SERVIO verification code is 482913…` |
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
{ "session": { "id": "…", "expiresAt": "…" }, "user": { "id": "…", "role": "…", "status": "active" } }
// 200 logged out → { "session": null, "user": null }
```

### 2.4 Sign out

```http
POST /api/auth/sign-out
Authorization: Bearer <token>
```

→ `200` → wipe token + Convex session → login screen.

---

## 3. Profile + Catalog (3 endpoints)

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
{ "name": "Ravi Kumar", "language": "en" }
```

| Field | Rule |
|-------|------|
| `name` | non-empty string |
| `avatarUrl` | key from §10 presign (`avatar`) |
| `language` | `en` \| `hi` |

→ `200` updated user. `400` nothing editable / bad value.

### 3.3 List services (skill picker source, public)

```http
GET /api/v1/services
```

```json
// 200
[
  {
    "id": "9f2c…", "name": "Plumbing", "slug": "plumbing",
    "iconUrl": null, "description": "Taps, pipes, leaks",
    "category": "home-services",
    "commissionPct": 10, "isActive": true
  }
]
```

---

## 4. Onboarding (8 endpoints)

Order: **register → skills → KYC docs → bank → `me` checklist**.
Matching gate: `kycStatus=approved` **AND** `status=active` **AND** online.

### 4.1 Register as worker (once)

```http
POST /api/v1/worker/register
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{
  "fullName": "Rahul Verma",
  "city": "Bengaluru",
  "lat": 12.9716,
  "lng": 77.5946,
  "skillServiceIds": ["9f2c…"]
}
```

| Field | Rule |
|-------|------|
| `fullName` | 1–120 chars, required |
| `city` | 1–80 chars, required |
| `lat` / `lng` | optional, −90..90 / −180..180 |
| `skillServiceIds` | 1–10 UUIDs from §3.3, all active, required |

```jsonc
// 201
{ "worker": { "id": "w…", "fullName": "Rahul Verma", "kycStatus": "pending", "status": "active" } }
// 409 — { "error": { "code": "CONFLICT", "message": "Worker already registered" } }
// 400 — unknown/inactive service in skillServiceIds
```

### 4.2 Add a skill

```http
POST /api/v1/worker/skills
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{ "serviceId": "9f2c…", "yearsExperience": 4 }
```

→ `201` skill row `{ "serviceId": "…", "yearsExperience": 4, "isActive": true }`.
`404` service not found · `409` already added.

### 4.3 Record a KYC document (repeat for each doc)

> Upload bytes first via §10 (`kind=kyc_document`), then attach the `key` here.

```http
POST /api/v1/worker/kyc-document
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{ "docType": "aadhaar_front", "objectKey": "kyc/<userId>/a1b2.jpg" }
```

| `docType` | `aadhaar_front` \| `aadhaar_back` \| `face_photo` \| `pan` |
|-----------|-----------------------------------------------------------|

→ `201` doc row (`status: "pending"`).

### 4.4 List my KYC documents

```http
GET /api/v1/worker/kyc-documents
Authorization: Bearer <token>
```

```json
// 200, newest first
[{ "id": "…", "docType": "aadhaar_front", "status": "pending", "createdAt": "…" }]
```

Poll until all `approved` (admin review). `rejected` → re-upload.

### 4.5 Save bank details

```http
POST /api/v1/worker/bank
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{
  "accountHolder": "Rahul Verma",
  "bankName": "HDFC Bank",
  "accountNumber": "50100234567890",
  "ifsc": "HDFC0001234"
}
```

| Field | Rule |
|-------|------|
| `accountNumber` | digits only, 9–18 |
| `ifsc` | `^[A-Z]{4}0[A-Z0-9]{6}$` (auto-uppercased) |

```json
// 201 — number stored AES-256-GCM encrypted, only masked form returned
{
  "id": "…", "accountHolder": "Rahul Verma", "bankName": "HDFC Bank",
  "accountNumberMasked": "XXXXXX7890", "ifsc": "HDFC0001234", "isVerified": false
}
```

### 4.6 Delete bank

```http
DELETE /api/v1/worker/bank
Authorization: Bearer <token>
```

→ `200 { "deleted": true }` · `404` none saved · `409` payout in flight.

### 4.7 My worker dashboard (home-screen state)

```http
GET /api/v1/worker/me
Authorization: Bearer <token>
```

```json
// 200
{
  "id": "w…", "userId": "usr_…",
  "fullName": "Rahul Verma", "city": "Bengaluru",
  "kycStatus": "pending", "status": "active",
  "ratingAvg": 0, "ratingCount": 0, "jobsCompleted": 0,
  "location": { "lat": 12.97, "lng": 77.59, "isOnline": false, "updatedAt": "…" },
  "skills": [{ "serviceId": "…", "yearsExperience": 4, "isActive": true }],
  "documents": [],
  "bank": null,
  "dues": { "duesPaisa": 0 }
}
// 404 — not registered → go to §4.1
```

### 4.8 Pending dues

```http
GET /api/v1/worker/dues
Authorization: Bearer <token>
```

→ `200 { "duesPaisa": 4500 }`. **`duesPaisa > 0` blocks offer accept (§6.2)** — show "Clear dues" CTA → §8.3.

---

## 5. Presence (1 endpoint)

### 5.1 Go online / offline

```http
POST /api/v1/worker/presence
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{ "online": true, "lat": 12.9716, "lng": 77.5946 }
```

```json
{ "online": false }
```

> `lat`+`lng` required when going online → `400` otherwise.
> → `201` updated §4.7 dashboard. Start the heartbeat loop after going online.

---

## 6. Offers Inbox (3 endpoints)

### 6.1 List my offers

```http
GET /api/v1/worker/offers?limit=50
Authorization: Bearer <token>
```

| Query | Rule |
|-------|------|
| `requestId` | optional UUID filter |
| `limit` | 1–100, default 50 |

```json
// 200, newest first — enriched with the request context for the offer card
[{
  "id": "offer-uuid", "requestId": "…",
  "status": "sent", "sentAt": "…",
  "title": "Bathroom tap leaking",
  "description": "Kitchen tap drips continuously",
  "photos": ["/request-photos/…"], "answers": { "…": "…" },
  "serviceId": "…", "serviceName": "Plumbing", "serviceSlug": "plumbing",
  "lat": 12.9716, "lng": 77.5946,
  "expiresAt": "…"
}]
```

`status`: `sent` → `seen` → `accepted` | `declined` | `withdrawn` | `taken_by_other`.

### 6.2 Accept an offer (win the job)

```http
POST /api/v1/worker/offers/:offerId/accept
Authorization: Bearer <token>
```

```jsonc
// 200 — atomic single-winner, job created in quote_pending
{
  "requestId": "…", "offerId": "…", "workerId": "w…",
  "jobId": "…", "accepted": true
}
// 404 — offer not found / not addressed to you
// 409 — taken by another worker | duesPaisa > 0 | request no longer searching
```

→ Navigate to job screen → §7.3 quote.

### 6.3 Decline an offer

```http
POST /api/v1/worker/offers/:offerId/decline
Authorization: Bearer <token>
```

→ `200 { "id": "ofr…", "status": "declined" }` · `409` already in another state.

---

## 7. Jobs — Worker Side (8 endpoints)

Lifecycle: `quote_pending` → (quote) → `quote_submitted` → customer approves → `start_pending` → (start OTP) → `in_progress` → (done) → `completion_pending` → (complete OTP) → `completed`.

### 7.1 My job history

```http
GET /api/v1/worker/jobs?status=in_progress
Authorization: Bearer <token>
```

→ `200 [job rows]` newest first, max 100. Omit `status` for all.

### 7.2 Get one job

```http
GET /api/v1/worker/jobs/:id
Authorization: Bearer <token>
```

→ `200` job + `request` (title, description, photos, answers, drop-in `lat`/`lng`) + `address` (the customer's saved address when the request used one — navigate from this) + `timeline` + `evidence` + `rating` + `worker` + `payment`. `404` not a participant.

### 7.3 Submit a quote

```http
POST /api/v1/worker/jobs/:id/quote
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{ "amountPaisa": 45000, "note": "Includes new washer kit", "durationMin": 90 }
```

| Field | Rule |
|-------|------|
| `amountPaisa` | ≥ 1, **required** |
| `note` | ≤ 1000 chars, optional |
| `durationMin` | 5–1440, optional |

→ `200` job (`quote_submitted`). `409` bad state.
⏱ Quote expires in **10 min** (sweeper cancels) — show a countdown.

### 7.4 Verify the start OTP (job starts here)

```http
POST /api/v1/worker/jobs/:id/start-otp/verify
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{ "otp": "482913" }
```

> The 6-digit code is on the **customer's** screen/SMS — the worker types what the customer reads out.

→ `200` job (`in_progress`). `401` wrong OTP (**3 attempts max**, persisted). `409` expired / not `start_pending` (customer must regenerate).

### 7.5 Mark done (generates completion OTP)

```http
POST /api/v1/worker/jobs/:id/done
Authorization: Bearer <token>
```

→ `200 { "status": "completion_pending" }`. Customer is notified (+SMS) to reveal the closing code. `409` bad state.

### 7.6 Verify the completion OTP (job closes, wallet credited)

```http
POST /api/v1/worker/jobs/:id/complete-otp/verify
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{ "otp": "918273", "materialsPaisa": 12000 }
```

→ `200` job (`completed`) → wallet credited (amount − commission). `401` wrong (3 max). `409` expired / not pending.

### 7.7 Add evidence

```http
POST /api/v1/worker/jobs/:id/evidence
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{ "kind": "photo", "objectKey": "<key from §10, kind=job_evidence>" }
```

```json
{ "kind": "note", "note": "Replaced inlet valve, tested twice." }
```

> Only in `in_progress` / `completed` → `201` evidence row, else `409`.

### 7.8 Flag customer behaviour (private)

```http
POST /api/v1/worker/jobs/:id/feedback
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{ "flagType": "no-show", "note": "Customer wasn't at the address" }
```

| `flagType` | `rude` \| `no-show` \| `unsafe` |
|------------|----------------------------------|

> Completed jobs only (`409` otherwise). Never shown publicly — admin eyes only. → `201`.

---

## 8. Wallet, Payouts & Dues (3 endpoints)

### 8.1 My wallet

```http
GET /api/v1/wallet
Authorization: Bearer <token>
```

```json
// 200
{
  "balancePaisa": 45500,
  "lockedPaisa": 0,
  "ledger": [
    { "type": "job_credit", "direction": "credit",
      "amountPaisa": 40500, "balanceAfterPaisa": 40500,
      "createdAt": "…" }
  ]
}
```

Last 20 ledger entries. `lockedPaisa` = held for in-flight payouts.

### 8.2 Request a payout

```http
POST /api/v1/payouts
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{ "amountPaisa": 20000 }
```

→ `201 { "payoutId": "po…", "status": "requested", "amountPaisa": 20000 }` (admin approves → processes).
`422` no bank saved / exceeds available balance.

### 8.3 Clear commission dues

```http
POST /api/v1/worker/dues/clear
Authorization: Bearer <token>
```

→ `200 { "clearedPaisa": 4500, "duesPaisa": 0 }` (debits wallet, unblocks §6.2).
`409` no dues / insufficient balance.

---

## 9. Chat, Notifications & Device (8 endpoints)

### 9.1 Chat history (per job, participant only)

```http
GET /api/v1/jobs/:id/chat?limit=100
Authorization: Bearer <token>
```

```json
// 200
[{ "id": "…", "jobId": "…", "senderId": "usr_…", "text": "On my way", "createdAt": "…" }]
```

Live send/receive: `POST /api/v1/jobs/:id/chat` persists the message, and the job's Convex chat feed (§11) appends it to the open thread — REST is history + offline fallback.

### 9.2 Chat unread count

```http
GET /api/v1/jobs/:id/chat/unread
Authorization: Bearer <token>
```

→ `200 { "unread": 2 }`.

### 9.3 Mark chat read

```http
POST /api/v1/jobs/:id/chat/read
Authorization: Bearer <token>
```

→ `200` (marks other party's messages read).

### 9.4 List notifications

```http
GET /api/v1/notifications?limit=50
Authorization: Bearer <token>
```

```json
// 200, newest first (also live via the Convex notification feed)
[{
  "id": "…", "type": "request_new",
  "title": "New request near you", "body": "…",
  "data": { "requestId": "…" },
  "readAt": null, "createdAt": "…"
}]
```

Key `type` values for the worker: `request_new` · `request_accepted` · `quote_*` · `job_otp_ready` · `job_completion_otp` · `job_started` · `job_completed` · `payment_received` · `request_expired`.

### 9.5 Unread count

```http
GET /api/v1/notifications/unread-count
Authorization: Bearer <token>
```

→ `200 { "unread": 3 }` (badge).

### 9.6 Mark notifications read

```http
PATCH /api/v1/notifications/read
PATCH /api/v1/notifications/read/:id
Authorization: Bearer <token>
```

→ `200 { "read": 5 }` / `200 { "read": 1 }`.

### 9.7 Register device (FCM push — call on login + token refresh)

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

→ `200` device row (upsert by user+token — safe to re-call).

---

## 10. Uploads (1 endpoint)

### 10.1 Get an ImageKit upload bundle

```http
POST /api/v1/uploads/presign
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{ "kind": "kyc_document", "fileName": "aadhaar.jpg", "contentType": "image/jpeg", "sizeBytes": 245760 }
```

| `kind` | Folder | Max |
|--------|--------|-----|
| `avatar` | `/avatars/<uid>` | 5 MB |
| `kyc_document` | `/kyc/<uid>` | 10 MB |
| `job_evidence` | `/job-evidence/<uid>` | 10 MB |
| `request_photo` | (customer use) | 5 MB |

`.jpg`/`.jpeg` only.

```json
// 201 — POST bytes to upload.url within 15 min, then use key
{
  "key": "/kyc/3f2k…/a1b2c3d4.jpg",
  "upload": {
    "url": "https://upload.imagekit.io/api/v1/files/upload",
    "publicKey": "public_xxx", "token": "6f1b…",
    "expire": 1735862399, "signature": "2c5d…",
    "fileName": "a1b2c3d4.jpg", "folder": "/kyc/3f2k…",
    "useUniqueFileName": "true"
  },
  "contentType": "image/jpeg",
  "expiresInSeconds": 900
}
// 422 — storage unconfigured / bad kind, name, type or size
```

Flow: `presign` → multipart POST (`file` + fields) to `upload.url` → store `key` via §4.3 / §6 / §7.7 / §3.2. Files never travel through the API.

---

## 11. Live data (Convex)

The worker app subscribes to a read-only Convex projection of PostgreSQL. The
API still owns every write; Convex is the fast path that tells the UI when a
committed row changed.

### 11.1 Setup

```ts
// 1. Mint a short-lived Convex JWT from the Better Auth session.
const { token } = await fetch(`${API_URL}/api/auth/token`, {
  headers: { Authorization: `Bearer ${sessionToken}` },
}).then((r) => r.json());

// 2. Give it to the Convex client (the app re-mints every ~14 min).
const client = new ConvexReactClient(process.env.EXPO_PUBLIC_CONVEX_URL!);
client.setAuth(async () => token);

// 3. Subscribe with the generated api object.
const offers = useQuery(api.offers.pendingForMe, isSignedIn ? {} : 'skip');
```

`EXPO_PUBLIC_CONVEX_URL` is the deployment URL (for example
`https://tame-schnauzer-47.convex.cloud`). When it is unset the app stays fully
functional over REST but receives no live updates.

The API and Convex URLs must belong to the **same environment**: a Convex
deployment only verifies JWTs from the API whose JWKS it was configured with.
Pairing a local API with a remote deployment fails with a `kid`/signature
error; for local-only work leave `EXPO_PUBLIC_CONVEX_URL` unset.

### 11.2 Subscriptions

| Query | Args | App action |
|---|---|---|
| `workers.me` | — | profile / presence refresh |
| `offers.pendingForMe` | — | refresh the offer inbox (§6.1) |
| `jobs.list` | `{ role: 'worker' }` | refresh the job list (§7.1) |
| `jobs.statusOf` | `{ jobId }` | refresh the open job (§7.2) |
| `chat.list` | `{ jobId, limit }` | append live chat bubbles (§9) |
| `notifications.list` | `{ limit }` | route new rows by `type` (§11.4) |
| `notifications.unreadCount` | — | badge count |

The app keeps TanStack Query as the source of truth: a subscription change
invalidates the matching REST query, and the screen re-reads the canonical row.
A dropped Convex connection therefore slows updates down, never corrupts state.

### 11.3 Writes (always REST)

| Action | Endpoint |
|---|---|
| Online / offline | `POST /api/v1/worker/presence` |
| Heartbeat + GPS | `POST /api/v1/worker/heartbeat` every ~30 s while online |
| Accept / decline offer | `POST /api/v1/worker/offers/:id/accept` · `/decline` |
| Send chat | `POST /api/v1/jobs/:id/chat` |
| Mark chat read | `POST /api/v1/jobs/:id/chat/read` |
| Mark notification read | `PATCH /api/v1/notifications/read/:id` |

Presence is authoritative in PostgreSQL: a missed heartbeat for 90 s drops the
worker out of matching even if the UI still says online. Never queue accept,
quote or OTP writes offline — they need live server truth (`409` otherwise).

### 11.4 Notification routing

| `type` | `data` | Action |
|--------|--------|--------|
| `request_new` | `{ requestId, distanceM? }` | Refresh §6.1, show live card + badge |
| `request_accepted` | `{ requestId }` | Someone won — refresh (may be you) |
| `job_started` / `job_completed` | `{ jobId }` | Refresh §7.1/§7.2 |
| `payment_received` | `{ jobId }` | Refresh §8.1 wallet |
| `request_expired` | `{ requestId }` | Drop the offer from the inbox |

### 11.5 Reconnect rules

- JWT expired → the provider re-mints from `/api/auth/token` and reconnects.
- Convex down → keep using REST; refresh offers/jobs on screen focus.
- App foregrounded → invalidate the job, wallet, profile and notification roots.

---

## 12. Build Roadmap

| Phase | Screens | Endpoints | Exit criteria |
|-------|---------|-----------|---------------|
| **1. Auth shell** | OTP → verify → splash gate | §2 + §3.1 | Token stored, `get-session` gates, 429 cooldown shown |
| **2. Onboarding wizard** | Register → skills → KYC ×4 → bank → checklist | §3.3, §4, §10 | `me.kycStatus` visible; blocked state until `approved` |
| **3. Home + presence** | Online toggle, dues banner | §4.7, §4.8, §5 + heartbeat | Online → heartbeat loop runs; dues>0 shows clear-CTA |
| **4. Offers** | Inbox + accept/decline | §6 + `offers.pendingForMe` | Accept → job screen; 409 copy for taken/dues |
| **5. Job execution** | Quote → OTP-in → progress → done → OTP-in → close | §7 + `jobs.statusOf` + chat §9.1–9.3 | Full state machine + 10-min quote timer + 3-attempt OTP UI |
| **6. Earnings** | Wallet, payout, dues | §8 | Payout request + dues clear flows |
| **7. Comms** | Chat, notifications, push | §9 + Convex subscriptions + FCM §9.7 | Live chat, badges, background push |
| **8. Hardening** | Offline, refresh, uploads | all | Reconnect policy, photo compress pre-presign, polling fallback |

---

## 13. Not Needed (skip these)

- Everything under `/api/v1/admin/*` — dashboard only (`403` for workers).
- Customer request endpoints (`POST /api/v1/requests`, `POST /api/v1/jobs/:id/quote/approve`, …) — customer app only.
- `POST /api/v1/jobs/:id/start-otp/reveal` / `complete-otp/reveal` — **customer** reveals; worker only verifies (§7.4, §7.6).
- `POST /api/v1/jobs/:id/payment/*` — customer pays; worker just watches §8.1.
- `POST /api/v1/jobs/:id/rating` — customer rates; worker sees result in §4.7.

---

*Generated from backend controllers: `workers.controller` · `worker-offers.controller` · `worker-jobs.controller` · `worker-wallet.controller` · `users.controller` · `catalog.controller` · `chat.controller` · `notifications.controller` · `devices.controller` · `uploads.controller` · Convex `convex/*.ts` + `docs/better-auth.json`. Full interactive reference: `https://<backend>/api-docs`.*
