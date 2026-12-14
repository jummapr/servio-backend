# SERVIO — Feature List (all apps, MVP → future)

> Convention:
> - **[MVP]** = must ship in first release
> - **[V2]** = soon after launch
> - **[Later]** = roadmap
> - **[NEW]** = feature I suggest you add (not in your source docs) — rationale under "Why we suggest" where useful

---

## A. Customer App

### A1. Onboarding & Account
| # | Feature | Priority |
|---|---|---|
| 1 | Mobile OTP login / registration (no password) — **via Better Auth phone-OTP plugin** | **MVP** |
| 2 | Profile: name, phone, avatar, optional email | **MVP** |
| 3 | Address book: Home / Office / Other + "drop pin on map" + geocoding | **MVP** |
| 4 | Multi-device sessions with logout-all | **MVP** |
| 5 | Referral code entry + rewards (credits) | **V2** **[NEW]** |
| 6 | Select default language (English / Hindi / regional) | **V2** **[NEW]** |

### A2. Home & Service Discovery
| # | Feature | Priority |
|---|---|---|
| 1 | Home screen: service grid — Plumbing, Electrical, Maid/Cleaning, AC Repair, Refrigerator Repair, Washing Machine Repair, Carpentry, Painting, Pest Control, Other | **MVP** |
| 2 | Service detail page: description, FAQs, what's included checklist | **MVP** |
| 3 | Search services | **MVP** **[NEW]** |
| 4 | "Frequent requests" quick actions (rebook last worker/job in one tap) | **V2** **[NEW]** |
| 5 | Scheduled bookings (book for tomorrow / next week) | **V2** |
| 6 | Recurring plan (weekly maid / monthly AC service) with locked price & slot | **V2** **[NEW]** |

### A3. Request Creation
| # | Feature | Priority |
|---|---|---|
| 1 | Create request: service → issue description → photos (up to 3) → address → "asap / later" → confirm | **MVP** |
| 2 | Service-specific question wizard (config-driven: e.g. "AC brand?", "number of taps?") | **MVP** |
| 3 | Live status card: Searching → Matched → Quote → Approved → In Progress → Done | **MVP** |
| 4 | Estimated price range shown at request time (from service base range) | **MVP** [NEW] |
| 5 | Request expiry countdown + auto radius-expand bump (transparent to user) | **MVP** [NEW] |

### A4. Matching & Worker Card
| # | Feature | Priority |
|---|---|---|
| 1 | Push/WS notification when a worker accepts | **MVP** |
| 2 | Worker card: name, photo, rating, jobs done count, experience, distance, verified badge | **MVP** |
| 3 | See quote amount + submit-time note from worker | **MVP** |
| 4 | Approve / Reject quote (reason picker for reject) | **MVP** |
| 5 | "Ask for lower price" counter-offer | **V2** **[NEW]** |
| 6 | Chat with worker (in-app) — masked until OTP exchange | **V2** |

### A5. Job Progress
| # | Feature | Priority |
|---|---|---|
| 1 | Job page: step timeline, worker live location on map, ETA | **MVP** |
| 2 | Anonymous call / chat button (relayed VOIP / masked) | **V2** [NEW, see 04] |
| 3 | Start OTP: 6-digit shown in-app, expires in 5 min | **MVP** |
| 4 | Job progress picker (Arrived / Working / Done) — optional manual statuses | **MVP** |
| 5 | Completion OTP: review summary (price + any extra materials) → confirm → complete | **MVP** |
| 6 | Live photo/video proof of work upload | **V2** **[NEW]** |
| 7 | Job evidence hub (photos, timestamps, chat) shown pre-completion | **V2** |

### A6. Payment
| # | Feature | Priority |
|---|---|---|
| 1 | Online payment via Razorpay: UPI, cards, netbanking, wallet | **MVP** |
| 2 | Offline payment flow — "I paid by cash / direct UPI" marker (so commission ledger is correct) | **MVP** |
| 3 | Wallet: credits/cashback, refunds into wallet | **V2** **[NEW]** |
| 4 | Receipt & PDF invoice after completion (email too) | **MVP** |
| 5 | Idempotent payment retry, failed-payment state visible | **MVP** |
| 6 | Split payment / milestone invoices for big jobs (later) | **V2** |

### A7. Post-Job
| # | Feature | Priority |
|---|---|---|
| 1 | Star rating (1–5) + tags (punctual, neat, good price) + review text | **MVP** |
| 2 | Worker can flag customer behaviour (unvisible abuse) | **MVP** [NEW] |
| 3 | Re-book same worker from history ("favorites") | **MVP** [NEW] |
| 4 | Request warranty: "report issue within 7 days" (SERVIO Protect) | **V2** |
| 5 | Service receipts archive (for GST/insurance) | **V2** |
| 6 | SOS / trusted-contact emergency share during job | **V2** [NEW] |

### A8. Account & Support
| # | Feature | Priority |
|---|---|---|
| 1 | Order history + request list w/ filters, search, export | **MVP** |
| 2 | Support chat + FAQs + ticket for complaints | **MVP** |
| 3 | Push notification preferences + quiet hours | **V2** |
| 4 | Deactivate/delete account | **V2** |

---

## B. Worker App

### B1. Onboarding & KYC
| # | Feature | Priority |
|---|---|---|
| 1 | Mobile OTP registration | **MVP** |
| 2 | Profile: name, phone, photo, location (map pin), city, availability | **MVP** |
| 3 | KYC docs: Aadhaar, PAN (optional), photo faces — upload via camera | **MVP** |
| 4 | Skills: pick service categories (multi-select) | **MVP** |
| 5 | KYC status screen (pending / approved / rejected + reason) | **MVP** |
| 6 | Bank account entry for payouts | **MVP** |
| 7 | In-app verify badge after KYC | **MVP** |

### B2. Presence & Work
| # | Feature | Priority |
|---|---|---|
| 1 | Online / Offline toggle (+ auto-offline on idle) | **MVP** |
| 2 | Live location streaming (only while online & in job) | **MVP** |
| 3 | Incoming request cards: service, distance, price hint, time — accept/decline | **MVP** |
| 4 | Accept → job open; see request details + customer's address on map + directions | **MVP** |
| 5 | Submit quote: amount + parts estimate(optional) + note + expected duration | **MVP** |
| 6 | Quote accepted / rejected notification | **MVP** |
| 7 | Start OTP entry screen (reads + verifies the customer-shown OTP) | **MVP** |
| 8 | Complete OTP entry after marking job done | **MVP** |
| 9 | Add "material cost" at completion (separate line from labour) | **MVP** [NEW] |
| 10 | Job evidence upload (photos/video) at completion for the evidence hub | **V2** |

### B3. Earnings & Account
| # | Feature | Priority |
|---|---|---|
| 1 | Earnings screen: today / week / month, list of jobs, amounts | **MVP** |
| 2 | Wallet: cleared balance, pending, available-to-withdraw | **MVP** |
| 3 | Withdraw to bank (RazorpayX / bank transfer) — admin-approved batch | **MVP** |
| 4 | Pending commission blocker: see dues + "clear now via UPI" | **MVP** |
| 5 | Weekly summary push/SMS | **V2** |
| 6 | Invoice / commission statement download | **MVP** |
| 7 | Subscription page (premium plan, reduce commission) | **V2** |
| 8 | Performance: rating history, badges/leaderboard by city | **V2** [NEW] |
| 9 | Referral: invite another worker → bonus | **V2** [NEW] |

---

## C. Admin Panel

### C1. Login & Roles
| # | Feature | Priority |
|---|---|---|
| 1 | Admin login + MFA (TOTP) | **MVP** |
| 2 | Role-based access (super-admin / ops / finance / support) | **MVP** |
| 3 | Full audit log of admin actions (who did what) | **MVP** [NEW, essential for trust] |

### C2. KYC & Directory
| # | Feature | Priority |
|---|---|---|
| 1 | Worker KYC review queue: documents, photo, approve/reject with reason | **MVP** |
| 2 | Customer directory (view, search, block) | **MVP** |
| 3 | Worker directory: profile, skills, rating, earnings, status | **MVP** |

### C3. Catalog & Settings
| # | Feature | Priority |
|---|---|---|
| 1 | Services CRUD: name, icon, description, enabled/disabled | **MVP** |
| 2 | Per-service question builder (for request wizards) | **MVP** |
| 3 | Commission % settings (default 10%, by service/city) | **MVP** |
| 4 | Feature flags (kill switch on requests/payments in an emergency) | **MVP** [NEW] |
| 5 | Notification templates (SMS/push) & broadcast composer (target by role/city/service) | **MVP** |
| 6 | Zone/radius configuration per city | **V2** |

### C4. Job Operations
| # | Feature | Priority |
|---|---|---|
| 1 | Live job board (map + list + status filter) | **MVP** |
| 2 | Job detail: full timeline, chat, evidence, payments | **MVP** |
| 3 | Ops actions: cancel, adjust quote, refund, attach note | **MVP** |
| 4 | Dispute queue: issue bundling + resolution + refund | **MVP** |
| 5 | Search jobs: filters (city, service, worker, time) + CSV export | **MVP** |

### C5. Finance
| # | Feature | Priority |
|---|---|---|
| 1 | Transaction ledger (payments, commission, refunds, adjustments) | **MVP** |
| 2 | Payout requests queue → batch approve → execute via gateway | **MVP** |
| 3 | Commission report: per worker/service/day | **MVP** |
| 4 | Manual wallet adjustment (credit/debit) with reason | **MVP** |

### C6. Analytics & Reports (Basic → Fancy)
| # | Feature | Priority |
|---|---|---|
| 1 | KPI dashboard: requests, match%, conversion, jobs, GMV, commission collected, avg rating | **MVP** |
| 2 | Daily/weekly/monthly reports + export | **MVP** |
| 3 | Funnel analytics: request → matched → quote approved → started → done → rated | **V2** |
| 4 | City / area demand heatmaps for supply planning | **V2** [NEW] |
| 5 | Worker performance & retention, skip-rate reports | **V2** |
| 6 | A/B experiments / feature flags dashboard | **V2** |

---

## D. Platform / Backend features (not app-specific)

| # | Feature | Priority |
|---|---|---|
| 1 | Auth via **Better Auth**: phone OTP login for apps, email+password + TOTP 2FA for admin, session management + built-in rate limiting | **MVP** |
| 2 | Real-time: WS events (matching, statuses, chat), FCM push, SMS fallback | **MVP** |
| 3 | Job state machine (guarded transitions, history table) | **MVP** |
| 4 | Matching engine (radius + online + skill + rating-weighted sort) | **MVP** |
| 5 | Payments: Razorpay orders, webhooks, refunds, idempotency | **MVP** |
| 6 | Commission ledger (online auto / offline pending), dues blocking | **MVP** |
| 7 | Worker presence + location (Redis + PostGIS) | **MVP** |
| 8 | Background jobs (BullMQ): expiry timers, OTP cleanup, notif fan-out, payout batches | **MVP** |
| 9 | Health checks (`/health/liveness`, `/health/readiness`), structured logs, tracing, Sentry | **MVP** |
| 10 | Caching (Redis) — hot paths: services list, worker cards, dashboards *(deferred: MVP uses DB + in-memory; Redis behind `REDIS_URL` later)* | **V2** |
| 11 | Idempotency keys + concurrency guards (double-accept protection) | **MVP** |
| 12 | Masked/(virtual) messaging + calls relay (later) | **V2** |

---

## E. Suggested features — why they matter (the "NEW" list, collected)

This is the part you didn't have in your requirement docs but *I* recommend adding. Each has a one-line "why".

| # | Feature | Why it matters |
|---|---|---|
| 1 | **Quote-first pricing** | Pros quote the actual job after reading the details, so the customer approves a real price instead of a guessed range |
| 2 | **Search + quick rebook / favorites** | Repeat jobs are the #1 cheap growth; rebook in one tap raises frequency & sticks both sides to platform |
| 3 | **Auto radius-expand** | Requests that find no worker die → expand 1 km every few minutes up to cap = far fewer dead requests |
| 4 | **"Paid offline" marker** | Correct commission ledger even when cash; also stops workers "forgetting to log payment" |
| 5 | **Counter-offer** | Customers who find very high quotes can negotiate in-app (worker can accept/reject); fewer abandoned quotes |
| 6 | **Material cost line** | Electricians/plumbers buy parts; separate line = trust + fewer disputes ("price changed at door") |
| 7 | **Worker rate back (behaviour tag)** | Stops a minority of abusive customers from ruining supply; no public rating, only flags |
| 8 | **Evidence hub + photo uploads** | Both parties upload before completion; if a dispute happens, admin sees facts fast, less he-said-she-said |
| 9 | **SERVIO Protect 7-day warranty** | Customers pay less fear; on-platform work is protected (bypass loses protection) — revenue & retention |
| 10 | **SOS / trusted-contact share** | Worker enters home; safety is a *feature* customers tell friends about |
| 11 | **Masked/virtual numbers + in-app chat** | The single strongest anti-bypass + privacy layer (workers never get personal numbers, "bypass" means circumventing the mask) |
| 12 | **Recurring plans** (maid twice-week schedule, AC AMC) | Locks steady demand → workers stay in app for tickets; compound economics |
| 13 | **Wallet credits & cashback** | Pushes future spending back to platform; refunds to wallet instead of bank (retention) |
| 14 | **Leaderboards & badges for workers** | Gamified standing → workers advertise *their* badge; status = desire to stay on platform |
| 15 | **Regional languages / voice input** | Critical adoption lever among technicians; request-filling gets much easier |
| 16 | **Emergency rate limiting / auto-cancel paths** | Protect the living: no-shows auto-freed to another worker rather than dead wait |

---

## F. Feature storehouses (nice-to-have backlog, not in MVP)

- Customer: loyalty points; UPI cashback; "family share"; multi-service bundle request; voice UI; scheduling arrival windows.
- Worker: multi-booking day planner; demand heatmap for where to go next; travel-time prediction; insurance marketplace; gig-fund scheme.
- Admin: surge pricing knobs; dynamic supply incentives; GST/TDS reporting; partner API (white-label); open data & smart-city integrations (later).

---

*Next: [`03-tech-stack.md`](03-tech-stack.md)*