# SERVIO — Product Overview

> **One-line definition:** SERVIO is a real-time, on-demand home-services marketplace — "Rapido/Uber for home services."

> **▶ Current build status:** We are building the **backend first**, as the only repo for now — TypeScript/NestJS + Drizzle ORM + PostgreSQL (connection string via `DATABASE_URL`; no Docker) + **Better Auth** (phone OTP for apps, email+password + 2FA for admin). The docs below describe the full product vision; the current implementation plan lives in `README.md`, `03-tech-stack.md`, and `06-backend-tasks.md`.

This document is the product-level entry point. If you read only one file, read this one.

---

## 1. What we are building

SERVIO replaces the way customers find and hire plumbers, electricians, maids, and repair technicians.

Instead of searching phone numbers, WhatsApp groups, Google Maps, or local references, a customer:

1. Opens SERVIO
2. Creates a service request ("my bathroom tap is leaking")
3. The request is sent to **nearby available workers**
4. A worker accepts → quotes a **final price**
5. Customer **approves** the price
6. Job **starts** with an OTP
7. Job **finishes** with another OTP
8. Customer **rates** the worker

That is the fundamental SERVIO loop. Everything else — payments, commission, anti-bypass, admin — exists to make this loop safe, transparent, and repeatable.

---

## 2. The three user systems

```
                        SERVIO
                          |
           +--------------+--------------+
           |              |              |
       Customer         Worker         Admin
         App             App           Panel
           |              |              |
           +---------- SERVIO Backend ---+
                       |
              Maps / OTP / Notifications
                       |
             Database / Payments / Comms
```

### Customer App (mobile)
For people who need services.

### Worker App (mobile)
For plumbers, electricians, maids, repair technicians (the supply side).

### Admin Panel (web)
For SERVIO internal operations — KYC review, job monitoring, payouts, catalog management, commission settings, reporting.

---

## 3. The SERVIO loop — one worked example

> Customer: "The electricity is gone."

1. **Login** — Customer signs in with mobile OTP.
2. **Select service** — Plumbing, Electrical, Maid/Cleaning, AC repair, Refrigerator repair, Washing machine repair, Carpentry, Painting, Pest control, Other.
3. **Create request** — "Electrician required" + description + location. Photos optional.
4. **Real-time matching** — SERVIO backend searches for **nearby, available, matching workers**:

```
Customer
   |
   | Request
   v
SERVIO Backend
   |----> Electrician A  (1.2 km)
   |----> Electrician B  (2.0 km)
   |----> Electrician C  (2.7 km)
   |----> Electrician D  (3.1 km)   <- only online/available workers
```

5. **Worker accepts** — A worker taps Accept. Customer + worker are partnered.
6. **Price control** — Worker enters final price, e.g. **₹450**. Customer sees the quote and **approves or rejects** — this is the anti-haggle, price-transparency mechanism.
7. **Job-start OTP** — Customer provides the OTP; worker enters it; **JOB STARTED**.
8. **Job-completion OTP** — On finish, the second OTP closes the job.
9. **Payment** — Online (platform) **or** offline (cash/UPI direct to worker).
10. **Rating** — Customer rates the worker (and can leave feedback).

---

## 4. Why this model matters (problem validation)

SERVIO is solving real, identifiable homeowner pain:

| Pain | How SERVIO addresses it |
|------|----------------------|
| No organized discovery | Request → matched supply, no phone-book hunting |
| No price transparency | Worker quotes inside the platform **before** the job starts; customer approves |
| No trust/safety | KYC'd workers, OTP-controlled start/finish, ratings, in-app history |
| No accountability | Every job leaves a digital record; disputes visible to admin |
| Disintermediation / bypassing | Anti-bypass system keeps quality + economics inside the platform (see §5) |

---

## 5. The anti-bypass system (most important commercial mechanism)

The biggest revenue & survival risk: a customer and worker meet once via SERVIO, then deal directly next time — SERVIO loses the transaction AND the 10% commission.

### Design philosophy
> Don't just tell users "don't bypass". Make staying on platform **useful and necessary**, and make bypassing **costly friction**.

### Mechanisms by design

| Lever | How it works |
|-------|--------------|
| **OTP-controlled jobs** | Jobs start & end only with platform OTPs → official digital record |
| **Price must be quoted inside** | Final price visible & approved inside; no "price at door" |
| **Ratings visible in-app** | Good reputation lives in the app; leaving = losing reputation |
| **Address book / job history** | Customer's *and* worker's service history stays on platform |
| **Wallet + commission ledger** | Every job (online **or** offline) creates a commission record |
| **Pending Commission → block new jobs** | Worker cannot accept a new job while dues are uncleared (the enforced stick) |
| **Virtual/masked numbers** *(suggested)* | Customer and worker never get each other's raw phone numbers; calls relayed through masked VoIP numbers, chat is in-app — direct contact requires deliberately "bypassing the mask" |
| **SERVIO Protect/warranty** *(suggested)* | Jobs booked on-platform carry a 7-day workmanship warranty + jump-the-queue repeat booking; off-platform work is not covered |
| **Referral bias / leaderboards + badges** *(suggested)* | Workers who stay active earn visible status, priority, and rewards |

### Philosophy statement (best-practice, from strategy docs)
Make the platform **a better place to work** than calling the same customer again. Commission is the revenue from transactions *created inside* the system — subscription & premium supply later (see §6).

---

## 6. Revenue model (current best understanding)

### Model in 3 stages

| Stage | Model |
|-------|-------|
| Early | **10% commission** per successful job |
| Later | Optional **premium worker subscription** (reduces commission, priority matches, analytics) |
| Mature | Mix: commissions + subscriptions + lead boosts + ads (admin-suggested) |

### Current target design

```
           SERVIO Revenue
                 |
          10% commission
                 |
           Successful jobs
                 |
        +-----------------+-----------------+
        |                   |                 |
   Online payment      Offline payment   Subscription (later)
        |                   |                 |
 Commission auto-    Commission records   Auto-deduct / break
    deducted             as pending        on subscription
        |                   |
        |              Must be cleared
        |            (before next job)
```

- **Online payment** → commission automatically deducted at payment time.
- **Offline payment** → commission recorded as pending; the worker must in-app "clear dues" (wallet / digital UPI link) before accepting more jobs.
- **Subscription (v2)** → workers pay a monthly fee for lower commission + priority placement.

---

## 7. Key product facts & assumptions (please confirm/adjust)

- **Country/currency:** India-first — INR (₹), UPI primary payment method.
- **Authentication:** Mobile OTP for customer/worker apps; email+password + 2FA for admin — **implemented via Better Auth** (phone-OTP + two-factor plugins).
- **KYC for workers:** Aadhaar + photo + document upload; admin verifies manually at MVP.
- **Matching:** Service category + radius + online availability. Radius tunable (start ~5 km).
- **Language support:** English (UI), Hindi / regional languages later (suggested).
- **Monetization:** 10% commission (configurable per-service/per-city from admin later).
- **Payment:** Both online (platform) and offline (direct) in MVP.

---

## 8. Product pillars (the non-negotiables)

1. **Speed** — a request must reach a worker in seconds, not minutes.
2. **Transparency** — price is fixed in the app before work starts; no surprises.
3. **Trust & safety** — OTP-gated start/finish, vetted workers, ratings, dispute trail.
4. **Economics** — commission above all; every job on or validated.
5. **Reliable real-time** — matching, presence, notifications, chat built-in from day one.

---

## 9. Where this document fits

| File | Purpose |
|------|---------|
| `00-overview.md` | This file — vision, loop, anti-bypass, revenue |
| `01-architecture.md` | System architecture, components, data flows, realtime |
| `02-features.md` | Complete feature list per app (MVP → future) + suggested features |
| `03-tech-stack.md` | Technology decisions + reasoning + alternatives |
| `04-database-schema.md` | Data model (tables, relations, indexes) |
| `05-api-design.md` | REST + Convex live contract, job state machine, errors |
| `06-backend-tasks.md` | Granular task breakdown — backend (phases) |
| `07-frontend-tasks.md` | Granular task breakdown — apps & admin |
| `08-mvp-scope-roadmap.md` | What ships in MVP, time expectations, launch plan |

---

*Next recommended reading: [`01-architecture.md`](01-architecture.md)*