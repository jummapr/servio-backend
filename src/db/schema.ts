import {
  boolean,
  integer,
  bigint,
  bigserial,
  index,
  numeric,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
  jsonb,
  unique,
} from 'drizzle-orm/pg-core';
import { user } from './auth-schema';

/**
 * SERVIO business tables (Drizzle) — schema index.
 *
 * This is what `drizzle-kit` watches (`npm run db:generate`). Better Auth
 * tables (`./auth-schema.ts`) merge in alongside; the merged set is exported
 * from `./index.ts` and used by `DrizzleService` and `auth.ts`.
 *
 * Conventions (docs/04-database-schema.md): UUID PKs, created_at/updated_at
 * on all tables, money as integer paise, JSONB for flexible bags. Auth-table
 * FK columns are `text` (Better Auth string ids).
 */

/** Service catalog (Phase 2) — first business table, per docs/04 §3. */
export const services = pgTable('services', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  iconUrl: text('icon_url'),
  description: text('description'),
  category: text('category').notNull().default('home-services'),
  commissionPct: integer('commission_pct').default(10),
  isActive: boolean('is_active').default(true),
});

/**
 * Home-screen offers — admin-managed promo cards (R-new).
 *
 * Two layouts share one row:
 *  - `image`    → a brand-designed banner (`imageKey` required);
 *  - `composed` → title/subtitle/badge/theme rendered natively, with an
 *                 optional background image and icon.
 *
 * `startsAt`/`endsAt` define the publishing window; `isActive` is the
 * operator's publish switch. The effective status (draft / scheduled / live /
 * expired) is derived, never stored, so it cannot drift.
 *
 * Counters are incremented atomically by the public event endpoint. ImageKit
 * file paths live in `imageKey`/`iconKey`; delivery URLs are built server-side.
 */
export const offers = pgTable(
  'offers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** `image` (uploaded banner) | `composed` (built from fields). */
    layout: varchar('layout', { length: 16 }).notNull().default('composed'),
    /** Render surface. v1 only serves `home`; kept explicit for future tabs. */
    placement: varchar('placement', { length: 24 }).notNull().default('home'),
    title: varchar('title', { length: 80 }).notNull(),
    subtitle: varchar('subtitle', { length: 140 }),
    badge: varchar('badge', { length: 24 }),
    /** Display-only promo code — there is no coupon redemption engine. */
    code: varchar('code', { length: 24 }),
    /** Preset palette: violet | midnight | mint | amber | rose. */
    theme: varchar('theme', { length: 16 }).notNull().default('violet'),
    /** ImageKit filePath (`offer-banners/<adminId>/<id>.jpg`). */
    imageKey: text('image_key'),
    /** ImageKit filePath (`offer-icons/<adminId>/<id>.png`). */
    iconKey: text('icon_key'),
    /** Whether the caption is drawn over an uploaded banner. */
    captionVisible: boolean('caption_visible').notNull().default(true),
    /** none | service | wallet | bookings | external. */
    ctaType: varchar('cta_type', { length: 16 }).notNull().default('none'),
    ctaLabel: varchar('cta_label', { length: 24 }),
    serviceId: uuid('service_id').references(() => services.id, {
      onDelete: 'set null',
    }),
    ctaUrl: text('cta_url'),
    priority: integer('priority').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    startsAt: timestamp('starts_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    impressions: integer('impressions').notNull().default(0),
    clicks: integer('clicks').notNull().default(0),
    createdBy: text('created_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index('offers_placement_active_idx').on(table.placement, table.isActive),
    index('offers_window_idx').on(table.startsAt, table.endsAt),
  ],
);

/**
 * U06 — the customer/worker address book (docs/04 §3).
 *
 * Geo: coordinates are always stored as lat/lng. The PostGIS `geom` column
 * from the docs is deliberately deferred — it requires the extension on the
 * host provider; lat/lng + the documented haversine fallback keep matching
 * (Phase 2) working on any PostgreSQL. When a provider with PostGIS is in
 * play, a follow-up migration can add `geom` and swap the matching query to
 * `ST_DWithin` (docs/04 §4).
 */
export const addresses = pgTable(
  'addresses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    label: varchar('label', { length: 20 }).notNull().default('home'), // home | office | other
    line1: varchar('line1', { length: 200 }).notNull(),
    line2: varchar('line2', { length: 200 }),
    landmark: varchar('landmark', { length: 200 }),
    city: varchar('city', { length: 80 }).notNull(),
    pincode: varchar('pincode', { length: 10 }).notNull(),
    lat: numeric('lat', { precision: 9, scale: 6, mode: 'number' }).notNull(),
    lng: numeric('lng', { precision: 9, scale: 6, mode: 'number' }).notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index('addresses_user_id_idx').on(table.userId),
    index('addresses_pincode_idx').on(table.pincode),
  ],
);

/**
 * U08 — append-only audit trail.
 *
 * Written from Better Auth `databaseHooks` in auth.ts for authentication
 * events (session create/delete, account link) and from admin ops (Phase 7).
 * Rows are never updated or deleted.
 */
export const auditLog = pgTable(
  'audit_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    actorId: text('actor_id'), // Better Auth user id, or null for system events
    action: varchar('action', { length: 40 }).notNull(),
    entityType: varchar('entity_type', { length: 40 }),
    entityId: text('entity_id'),
    metadata: jsonb('metadata')
      .notNull()
      .default({})
      .$type<Record<string, unknown>>(),
    ipAddress: varchar('ip_address', { length: 45 }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('audit_log_actor_id_created_at_idx').on(
      table.actorId,
      table.createdAt,
    ),
    index('audit_log_action_idx').on(table.action),
  ],
);

/**
 * R02 — request wizard configuration, per service (docs/04 §3).
 * `inputType`: text | select | number | photo. `options` drives select inputs.
 */
export const serviceQuestions = pgTable(
  'service_questions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    serviceId: uuid('service_id')
      .notNull()
      .references(() => services.id, { onDelete: 'cascade' }),
    question: text('question').notNull(),
    inputType: varchar('input_type', { length: 20 }).notNull().default('text'),
    options: jsonb('options').default([]).$type<string[]>(),
    required: boolean('required').default(false),
    sortOrder: integer('sort_order').default(0),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index('service_questions_service_id_idx').on(table.serviceId)],
);

/**
 * Worker directory — Phase 2 adds the minimal record matching needs (skills,
 * presence, rating); Phase 3 (W01/W02) extends it with KYC docs and payouts.
 */
export const workers = pgTable(
  'workers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .unique()
      .references(() => user.id, { onDelete: 'cascade' }),
    fullName: varchar('full_name', { length: 120 }),
    city: varchar('city', { length: 80 }),
    kycStatus: varchar('kyc_status', { length: 20 })
      .notNull()
      .default('pending'),
    kycReason: text('kyc_reason'),
    ratingAvg: numeric('rating_avg', { precision: 4, scale: 2, mode: 'number' })
      .default(0)
      .notNull(),
    ratingCount: integer('rating_count').default(0).notNull(),
    jobsCompleted: integer('jobs_completed').default(0).notNull(),
    status: varchar('status', { length: 20 }).notNull().default('active'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index('workers_kyc_status_idx').on(table.kycStatus),
    index('workers_status_idx').on(table.status),
  ],
);

/** Which service categories a worker offers (Phase 2 matching + Phase 3 skills). */
export const workerSkills = pgTable(
  'worker_skills',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workerId: uuid('worker_id')
      .notNull()
      .references(() => workers.id, { onDelete: 'cascade' }),
    serviceId: uuid('service_id')
      .notNull()
      .references(() => services.id, { onDelete: 'cascade' }),
    yearsExperience: integer('years_experience').default(0).notNull(),
    isActive: boolean('is_active').default(true).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique('worker_skills_worker_service_unique').on(
      table.workerId,
      table.serviceId,
    ),
    index('worker_skills_service_id_idx').on(table.serviceId),
  ],
);

/**
 * Latest worker location feed + presence (docs/04 §3 W03).
 *
 * Without PostGIS this holds lat/lng and the haversine provider computes the
 * radius; `is_online` + `updated_at` model the "online but stale → offline"
 * rule (docs/01 §4.2) until Redis presence exists.
 */
export const workerLocations = pgTable(
  'worker_locations',
  {
    workerId: uuid('worker_id')
      .primaryKey()
      .references(() => workers.id, { onDelete: 'cascade' }),
    lat: numeric('lat', { precision: 9, scale: 6, mode: 'number' }).notNull(),
    lng: numeric('lng', { precision: 9, scale: 6, mode: 'number' }).notNull(),
    /**
     * A snapshot of the place the worker pinned, when they picked a directory
     * area instead of a live GPS fix. Matching still uses `lat`/`lng`; these
     * columns exist so every device can show the same area name without
     * reverse-geocoding, and so the app can preselect the place again.
     */
    label: text('label'),
    placeId: text('place_id'),
    placeKind: text('place_kind'),
    area: text('area'),
    /**
     * `gps` — a live fix the heartbeat may refresh.
     * `manual` — a directory place the heartbeat must never overwrite.
     */
    source: text('source').default('gps').notNull(),
    isOnline: boolean('is_online').default(false).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index('worker_locations_is_online_idx').on(table.isOnline)],
);

/**
 * R03 — a customer's service request. Status: draft → searching → accepted |
 * expired | cancelled. `radius_km` is the currently expanded search radius
 * (starts at REQUEST_START_RADIUS_KM, +1 each interval up to MAX, docs/02 A3);
 * `expires_at` is the hard deadline enforced by the sweeper (R06).
 */
export const requests = pgTable(
  'requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: text('customer_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    serviceId: uuid('service_id')
      .notNull()
      .references(() => services.id),
    title: varchar('title', { length: 120 }).notNull(),
    description: text('description'),
    photos: jsonb('photos').default([]).$type<string[]>(),
    answers: jsonb('answers').default({}).$type<Record<string, unknown>>(),
    addressId: uuid('address_id').references(() => addresses.id),
    lat: numeric('lat', { precision: 9, scale: 6, mode: 'number' }).notNull(),
    lng: numeric('lng', { precision: 9, scale: 6, mode: 'number' }).notNull(),
    status: varchar('status', { length: 20 }).notNull().default('searching'),
    radiusKm: numeric('radius_km', { precision: 4, scale: 1, mode: 'number' })
      .default(5)
      .notNull(),
    cancellationReason: varchar('cancellation_reason', { length: 40 }),
    /**
     * Direct booking — when set, this request is offered only to this worker
     * and is excluded from the radius-expansion broadcast. `set null` keeps the
     * request history intact if the worker is deleted.
     */
    directWorkerId: uuid('direct_worker_id').references(() => workers.id, {
      onDelete: 'set null',
    }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index('requests_status_idx').on(table.status),
    index('requests_customer_created_at_idx').on(
      table.customerId,
      table.createdAt,
    ),
  ],
);

/**
 * R08 — a broadcast offer sent to one candidate worker for a request.
 * `sent` → `accepted` (winner) / `declined` / `seen` / `taken_by_other`.
 */
export const requestOffers = pgTable(
  'request_offers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestId: uuid('request_id')
      .notNull()
      .references(() => requests.id, { onDelete: 'cascade' }),
    workerId: uuid('worker_id')
      .notNull()
      .references(() => workers.id, { onDelete: 'cascade' }),
    status: varchar('status', { length: 20 }).notNull().default('sent'),
    sentAt: timestamp('sent_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('request_offers_request_id_idx').on(table.requestId),
    index('request_offers_worker_id_idx').on(table.workerId),
    index('request_offers_worker_status_idx').on(table.workerId, table.status),
  ],
);

/** RT02-lite — in-app notification rows (push/SMS arrive in Phase 6). */
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    type: varchar('type', { length: 40 }).notNull(),
    title: text('title').notNull(),
    body: text('body'),
    data: jsonb('data').default({}).$type<Record<string, unknown>>(),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('notifications_user_read_at_idx').on(table.userId, table.readAt),
  ],
);

/**
 * W02 — KYC documents for workers (docs/04 §3): aadhaar_front, aadhaar_back,
 * face_photo, pan. `objectKey` is the S3/R2 key from the presigned upload
 * (U07). `status` per doc; `reviewed_by/reviewed_at` set by the admin queue
 * (W06). PII never leaves the API as raw text.
 */
export const kycDocuments = pgTable(
  'kyc_documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workerId: uuid('worker_id')
      .notNull()
      .references(() => workers.id, { onDelete: 'cascade' }),
    docType: varchar('doc_type', { length: 20 }).notNull(), // aadhaar_front | aadhaar_back | face_photo | pan
    objectKey: text('object_key').notNull(),
    status: varchar('status', { length: 20 }).notNull().default('pending'), // pending | approved | rejected
    reviewedBy: text('reviewed_by'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index('kyc_documents_worker_id_idx').on(table.workerId),
    index('kyc_documents_status_idx').on(table.status),
  ],
);

/**
 * W04 — payout bank account (docs/04 §3). The account number is stored
 * encrypted at rest (AES-256-GCM via CryptoService); masked values are the
 * only thing that ever leaves the API.
 */
export const payoutBanks = pgTable(
  'payout_banks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workerId: uuid('worker_id')
      .notNull()
      .unique()
      .references(() => workers.id, { onDelete: 'cascade' }),
    accountHolder: varchar('account_holder', { length: 120 }).notNull(),
    bankName: varchar('bank_name', { length: 120 }).notNull(),
    accountNumberEnc: text('account_number_enc').notNull(), // AES-256-GCM ciphertext
    ifsc: varchar('ifsc', { length: 11 }).notNull(),
    isVerified: boolean('is_verified').default(false).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index('payout_banks_worker_id_idx').on(table.workerId)],
);

/**
 * W07 — pending-commission dues (docs/04 §5). A row with `duesPaisa > 0`
 * blocks the worker from accepting new jobs until they clear it
 * ("clear dues" → Razorpay UPI link in Phase 5; the ledger entry records it).
 */
export const workerDues = pgTable(
  'worker_due',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workerId: uuid('worker_id')
      .notNull()
      .unique()
      .references(() => workers.id, { onDelete: 'cascade' }),
    duesPaisa: integer('dues_paisa').default(0).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index('worker_due_worker_id_idx').on(table.workerId)],
);

/**
 * J01 — a job: created in `quote_pending` when a worker accepts a request.
 * The status machine (docs/05 §7) is enforced by JobsService transitions.
 * OTP fields: hash = sha256(salt+plain) for verification; `enc` = AES-GCM
 * (CryptoService) so the customer can reveal the code; 5-min TTL, 3 attempts.
 */
export const jobs = pgTable(
  'jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestId: uuid('request_id')
      .notNull()
      .unique()
      .references(() => requests.id, { onDelete: 'cascade' }),
    customerId: text('customer_id')
      .notNull()
      .references(() => user.id),
    workerId: uuid('worker_id')
      .notNull()
      .references(() => workers.id),
    serviceId: uuid('service_id')
      .notNull()
      .references(() => services.id),
    status: varchar('status', { length: 40 })
      .notNull()
      .default('quote_pending'),
    quotePaisa: integer('quote_paisa'),
    quoteNote: text('quote_note'),
    quoteDurationMin: integer('quote_duration_min'),
    labourPaisa: integer('labour_paisa'),
    materialsPaisa: integer('materials_paisa'),
    startOtpHash: varchar('start_otp_hash', { length: 128 }),
    startOtpEnc: text('start_otp_enc'),
    startOtpExpiresAt: timestamp('start_otp_expires_at', {
      withTimezone: true,
    }),
    startOtpVerifiedAt: timestamp('start_otp_verified_at', {
      withTimezone: true,
    }),
    startOtpAttempts: integer('start_otp_attempts').default(0).notNull(),
    completeOtpHash: varchar('complete_otp_hash', { length: 128 }),
    completeOtpEnc: text('complete_otp_enc'),
    completeOtpExpiresAt: timestamp('complete_otp_expires_at', {
      withTimezone: true,
    }),
    completeOtpVerifiedAt: timestamp('complete_otp_verified_at', {
      withTimezone: true,
    }),
    completeOtpAttempts: integer('complete_otp_attempts').default(0).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    cancelledReason: varchar('cancelled_reason', { length: 200 }),
    paymentMethod: varchar('payment_method', { length: 20 }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index('jobs_request_id_idx').on(table.requestId),
    index('jobs_status_idx').on(table.status),
    index('jobs_worker_status_idx').on(table.workerId, table.status),
    index('jobs_customer_status_idx').on(table.customerId, table.status),
    index('jobs_completed_at_idx').on(table.completedAt),
  ],
);

/**
 * Booking fee / advance (₹149) — collected BEFORE a request is created.
 *
 * The fee is an advance towards the final quote, not a platform fee: when the
 * job settles, `bookingCreditPaisa` is deducted from the quote and the
 * customer only pays the remainder. A cancellation before the job starts
 * releases it back to `paid` (reusable); a cancellation after the job started
 * forfeits it (non-refundable).
 *
 * status: pending → paid → applied → settled | forfeited
 * (`refunded` is used by the admin refund path)
 */
export const bookingPayments = pgTable(
  'booking_payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: text('customer_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    amountPaisa: bigint('amount_paisa', { mode: 'number' }).notNull(),
    status: varchar('status', { length: 20 }).notNull().default('pending'),
    requestId: uuid('request_id').references(() => requests.id, {
      onDelete: 'set null',
    }),
    jobId: uuid('job_id').references(() => jobs.id, { onDelete: 'set null' }),
    gateway: varchar('gateway', { length: 20 }).default('local'),
    gatewayOrderId: varchar('gateway_order_id', { length: 128 }),
    gatewayPaymentId: varchar('gateway_payment_id', { length: 128 }),
    gatewayRefundId: varchar('gateway_refund_id', { length: 128 }),
    idempotencyKey: varchar('idempotency_key', { length: 128 }).unique(),
    refundedPaisa: bigint('refunded_paisa', { mode: 'number' })
      .notNull()
      .default(0),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    appliedAt: timestamp('applied_at', { withTimezone: true }),
    settledAt: timestamp('settled_at', { withTimezone: true }),
    forfeitedAt: timestamp('forfeited_at', { withTimezone: true }),
    /** Set when a pre-start cancellation moved the advance into the wallet. */
    creditedAt: timestamp('credited_at', { withTimezone: true }),
    metadata: jsonb('metadata').default({}).$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    unique('booking_payments_request_unique').on(table.requestId),
    index('booking_payments_customer_status_idx').on(
      table.customerId,
      table.status,
    ),
    index('booking_payments_gateway_order_idx').on(table.gatewayOrderId),
  ],
);

/** J06 — immutable status history: every transition writes one row. */
export const jobStatusEvents = pgTable(
  'job_status_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    fromStatus: varchar('from_status', { length: 40 }),
    toStatus: varchar('to_status', { length: 40 }).notNull(),
    actorType: varchar('actor_type', { length: 10 }).notNull(), // customer | worker | system | admin
    actorId: text('actor_id'),
    metadata: jsonb('metadata').default({}).$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index('job_status_events_job_id_idx').on(table.jobId)],
);

/** J08 — customer rating (unique per job) + private worker feedback. */
export const ratings = pgTable(
  'ratings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    jobId: uuid('job_id')
      .notNull()
      .unique()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    customerId: text('customer_id')
      .notNull()
      .references(() => user.id),
    workerId: uuid('worker_id')
      .notNull()
      .references(() => workers.id),
    stars: integer('stars').notNull(), // 1..5
    tags: jsonb('tags').default([]).$type<string[]>(),
    comment: text('comment'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index('ratings_worker_id_idx').on(table.workerId)],
);

export const workerFeedback = pgTable(
  'worker_feedback',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    flagType: varchar('flag_type', { length: 20 }).notNull(), // rude | no-show | unsafe
    note: text('note'),
    workerId: uuid('worker_id')
      .notNull()
      .references(() => workers.id),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index('worker_feedback_job_id_idx').on(table.jobId)],
);

/** J09 — evidence hub: photo keys + notes attached to a job. */
export const jobEvidence = pgTable(
  'job_evidence',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    uploaderId: text('uploader_id')
      .notNull()
      .references(() => user.id),
    kind: varchar('kind', { length: 10 }).notNull(), // photo | note
    objectKey: text('object_key'),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index('job_evidence_job_id_idx').on(table.jobId)],
);

/**
 * P05 — wallet. Balance is NEVER written directly; it is derived and
 * maintained via the append-only ledger (docs/04 §5 "balance maintained only
 * via ledger rows"). `lockedPaisa` holds in-flight payout amounts.
 */
export const wallets = pgTable(
  'wallets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerType: varchar('owner_type', { length: 10 }).notNull(), // worker | customer
    ownerId: text('owner_id').notNull(), // worker id or user id
    balancePaisa: bigint('balance_paisa', { mode: 'number' })
      .default(0)
      .notNull(),
    lockedPaisa: bigint('locked_paisa', { mode: 'number' })
      .default(0)
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    unique('wallets_owner_unique').on(table.ownerType, table.ownerId),
  ],
);

/**
 * P05 — the append-only double-entry ledger. Every money movement is a row
 * here; rows are never updated or deleted (docs/04 §6 "audit/ledger rows never
 * deleted"). `balance_after_paisa` snapshots the wallet balance after the
 * entry so history is inspectable without summing.
 *
 * types: job_credit | commission_debit | commission_cleared | payout | refund | adjustment | wallet_topup
 */
export const ledgerEntries = pgTable(
  'ledger_entries',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    walletId: uuid('wallet_id').references(() => wallets.id),
    jobId: uuid('job_id').references(() => jobs.id),
    type: varchar('type', { length: 40 }).notNull(),
    direction: varchar('direction', { length: 6 }).notNull(), // debit | credit
    amountPaisa: bigint('amount_paisa', { mode: 'number' }).notNull(),
    balanceAfterPaisa: bigint('balance_after_paisa', {
      mode: 'number',
    }).notNull(),
    referenceId: uuid('reference_id'), // payment id / payout id
    metadata: jsonb('metadata').default({}).$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('ledger_wallet_created_at_idx').on(table.walletId, table.createdAt),
    index('ledger_job_id_idx').on(table.jobId),
    index('ledger_type_idx').on(table.type),
  ],
);

/**
 * Wallet funding lots — where each credit came from.
 *
 * A lot is the unit that makes a wallet balance refundable. Money that entered
 * through a captured gateway payment (`booking_refund`, `topup`) can be
 * refunded to that payment; money credited without a captured payment
 * (`booking_excess`, admin adjustments) is usable but not refundable.
 *
 * `remaining = amountPaisa - consumedPaisa - refundedPaisa`.
 */
export const walletFundings = pgTable(
  'wallet_fundings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id, { onDelete: 'cascade' }),
    /** booking_refund | topup | booking_excess */
    source: varchar('source', { length: 20 }).notNull(),
    /** Booking id, top-up id, or payment id this lot came from. */
    sourceId: uuid('source_id'),
    /** razorpay | local | none */
    gateway: varchar('gateway', { length: 20 }).notNull().default('none'),
    gatewayPaymentId: varchar('gateway_payment_id', { length: 128 }),
    gatewayOrderId: varchar('gateway_order_id', { length: 128 }),
    amountPaisa: bigint('amount_paisa', { mode: 'number' }).notNull(),
    consumedPaisa: bigint('consumed_paisa', { mode: 'number' })
      .notNull()
      .default(0),
    refundedPaisa: bigint('refunded_paisa', { mode: 'number' })
      .notNull()
      .default(0),
    metadata: jsonb('metadata').default({}).$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index('wallet_fundings_wallet_created_idx').on(
      table.walletId,
      table.createdAt,
    ),
    index('wallet_fundings_source_idx').on(table.source, table.sourceId),
  ],
);

/**
 * One wallet-funded purchase. Keeps the allocation to funding lots so a
 * pre-start cancellation can restore exactly the lots that paid for it.
 */
export const walletSpends = pgTable(
  'wallet_spends',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id, { onDelete: 'cascade' }),
    /** booking | job */
    referenceType: varchar('reference_type', { length: 20 }).notNull(),
    referenceId: uuid('reference_id').notNull(),
    amountPaisa: bigint('amount_paisa', { mode: 'number' }).notNull(),
    reversedPaisa: bigint('reversed_paisa', { mode: 'number' })
      .notNull()
      .default(0),
    /** spent | reversed */
    status: varchar('status', { length: 20 }).notNull().default('spent'),
    reversedAt: timestamp('reversed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    unique('wallet_spends_reference_unique').on(
      table.referenceType,
      table.referenceId,
    ),
    index('wallet_spends_wallet_idx').on(table.walletId),
  ],
);

/** The funding-lot allocations of one wallet spend. */
export const walletSpendFundings = pgTable(
  'wallet_spend_fundings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spendId: uuid('spend_id')
      .notNull()
      .references(() => walletSpends.id, { onDelete: 'cascade' }),
    fundingId: uuid('funding_id')
      .notNull()
      .references(() => walletFundings.id),
    amountPaisa: bigint('amount_paisa', { mode: 'number' }).notNull(),
    reversedPaisa: bigint('reversed_paisa', { mode: 'number' })
      .notNull()
      .default(0),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique('wallet_spend_fundings_unique').on(table.spendId, table.fundingId),
    index('wallet_spend_fundings_spend_idx').on(table.spendId),
  ],
);

/**
 * P02-style wallet top-up: a gateway order that adds money to the customer
 * wallet. Statuses: pending → paid → refunded (partial refunds keep paid and
 * set `refundedPaisa`).
 */
export const walletTopups = pgTable(
  'wallet_topups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: text('customer_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    amountPaisa: bigint('amount_paisa', { mode: 'number' }).notNull(),
    status: varchar('status', { length: 20 }).notNull().default('pending'),
    gateway: varchar('gateway', { length: 20 }).notNull().default('local'),
    gatewayOrderId: varchar('gateway_order_id', { length: 128 }),
    gatewayPaymentId: varchar('gateway_payment_id', { length: 128 }),
    idempotencyKey: varchar('idempotency_key', { length: 128 }).unique(),
    refundedPaisa: bigint('refunded_paisa', { mode: 'number' })
      .notNull()
      .default(0),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index('wallet_topups_customer_status_idx').on(
      table.customerId,
      table.status,
    ),
    index('wallet_topups_gateway_order_idx').on(table.gatewayOrderId),
  ],
);

/** A request to refund wallet balance to the original payment method(s). */
export const walletWithdrawals = pgTable(
  'wallet_withdrawals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: text('customer_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id),
    amountPaisa: bigint('amount_paisa', { mode: 'number' }).notNull(),
    /** processing | processed | failed */
    status: varchar('status', { length: 20 }).notNull().default('processing'),
    idempotencyKey: varchar('idempotency_key', { length: 128 }).unique(),
    failureReason: text('failure_reason'),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index('wallet_withdrawals_customer_created_idx').on(
      table.customerId,
      table.createdAt,
    ),
    index('wallet_withdrawals_status_idx').on(table.status),
  ],
);

/** One gateway refund per funding lot used by a withdrawal. */
export const walletWithdrawalRefunds = pgTable(
  'wallet_withdrawal_refunds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    withdrawalId: uuid('withdrawal_id')
      .notNull()
      .references(() => walletWithdrawals.id, { onDelete: 'cascade' }),
    fundingId: uuid('funding_id')
      .notNull()
      .references(() => walletFundings.id),
    amountPaisa: bigint('amount_paisa', { mode: 'number' }).notNull(),
    gatewayRefundId: varchar('gateway_refund_id', { length: 128 }),
    /** pending | processed | failed */
    status: varchar('status', { length: 20 }).notNull().default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index('wallet_withdrawal_refunds_withdrawal_idx').on(table.withdrawalId),
    index('wallet_withdrawal_refunds_gateway_idx').on(table.gatewayRefundId),
  ],
);

/**
 * P02/P03 — payment record per job. `commissionPct/Paisa` snapshot the
 * service commission at job time (docs/04 §3). `idempotency_key` is unique so
 * retries/webhook replays never double-post. `gateway` is razorpay or `local`
 * (the demo provider when no Razorpay creds are configured).
 */
export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    jobId: uuid('job_id')
      .notNull()
      .unique()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    amountPaisa: bigint('amount_paisa', { mode: 'number' }).notNull(),
    /** The booking advance applied to this job (₹149 by default). */
    bookingPaymentId: uuid('booking_payment_id').references(
      () => bookingPayments.id,
    ),
    bookingCreditPaisa: bigint('booking_credit_paisa', { mode: 'number' })
      .notNull()
      .default(0),
    /**
     * What the customer actually owes now (`amountPaisa - bookingCreditPaisa`).
     * Nullable so historical rows fall back to `amountPaisa`.
     */
    amountDuePaisa: bigint('amount_due_paisa', { mode: 'number' }),
    commissionPct: numeric('commission_pct', {
      precision: 5,
      scale: 2,
      mode: 'number',
    }).default(10),
    commissionPaisa: bigint('commission_paisa', { mode: 'number' })
      .notNull()
      .default(0),
    method: varchar('method', { length: 20 }).notNull(), // online | offline
    status: varchar('status', { length: 20 }).notNull().default('pending'), // pending | paid | failed | refunded | cancelled
    gateway: varchar('gateway', { length: 20 }).default('local'),
    gatewayOrderId: varchar('gateway_order_id', { length: 128 }),
    gatewayPaymentId: varchar('gateway_payment_id', { length: 128 }),
    gatewayRefundId: varchar('gateway_refund_id', { length: 128 }),
    idempotencyKey: varchar('idempotency_key', { length: 128 }).unique(),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    refundedAt: timestamp('refunded_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index('payments_job_id_idx').on(table.jobId)],
);

/**
 * P07 — worker payout request. Status: requested → approved → processed
 * (RazorpayX transfer in P07 wired via the provider) | failed. The payout
 * amount is locked in the wallet while in flight.
 */
export const payouts = pgTable(
  'payouts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workerId: uuid('worker_id')
      .notNull()
      .references(() => workers.id),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id),
    amountPaisa: bigint('amount_paisa', { mode: 'number' }).notNull(),
    status: varchar('status', { length: 20 }).notNull().default('requested'), // requested | approved | processed | failed
    bankAccountId: uuid('bank_account_id').references(() => payoutBanks.id),
    gatewayRef: varchar('gateway_ref', { length: 128 }),
    requestedAt: timestamp('requested_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index('payouts_worker_id_idx').on(table.workerId)],
);

/**
 * RT03 — device registry for FCM push (docs/04 §3). One row per device/token;
 * tokens rotate, so upsert by (user_id, fcm_token). `last_seen_at` lets the
 * sweeper prune dead tokens later.
 */
export const devices = pgTable(
  'devices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    platform: varchar('platform', { length: 10 }).notNull(), // android | ios
    fcmToken: text('fcm_token').notNull(),
    appVersion: varchar('app_version', { length: 20 }),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    unique('devices_user_token_unique').on(table.userId, table.fcmToken),
    index('devices_user_id_idx').on(table.userId),
  ],
);

/**
 * RT06 — basic per-job chat (docs/05 §6; media/v2 later). Messages belong to a
 * job and both parties may read them; `readAt` per message powers unread counts.
 */
export const chatMessages = pgTable(
  'chat_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    senderId: text('sender_id')
      .notNull()
      .references(() => user.id),
    text: text('text').notNull(),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('chat_messages_job_created_idx').on(table.jobId, table.createdAt),
  ],
);

/**
 * A08 — feature flags + emergency kill switches (docs/02 C3.4).
 * `flagKey` e.g. requests_enabled | payments_enabled | bookings_enabled.
 * When a kill switch is false, the corresponding write path is rejected.
 */
export const featureFlags = pgTable(
  'feature_flags',
  {
    key: varchar('key', { length: 40 }).primaryKey(),
    enabled: boolean('enabled').default(true).notNull(),
    description: varchar('description', { length: 200 }),
    updatedBy: text('updated_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index('feature_flags_key_idx').on(table.key)],
);

/**
 * A06 — broadcast composer history: the audience + template snapshot of each
 * admin broadcast (for re-send + audit). Push/SMS fan-out happens on send.
 */
export const broadcasts = pgTable(
  'broadcasts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    audience: varchar('audience', { length: 20 }).notNull(), // customer | worker | all
    city: varchar('city', { length: 80 }),
    serviceId: uuid('service_id').references(() => services.id),
    title: text('title').notNull(),
    body: text('body').notNull(),
    type: varchar('type', { length: 20 }).notNull().default('broadcast'),
    sentById: text('sent_by_id').references(() => user.id),
    recipientCount: integer('recipient_count').default(0).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index('broadcasts_created_at_idx').on(table.createdAt)],
);
