import { defineSchema, defineTable } from 'convex/server';
import { v } from 'convex/values';

/**
 * SERVIO live data model.
 *
 * Convex owns the real-time surface of the marketplace:
 *  - worker directory + live presence/location (matching input)
 *  - requests and offers (live worker inbox)
 *  - jobs and their immutable status timeline (live job screens)
 *  - per-job chat, notifications and broadcasts
 *
 * PostgreSQL remains the transactional system of record for money, auth and
 * the PostgreSQL-only tables (wallet, payments, KYC documents, …). NestJS
 * mirrors every committed change into Convex through the secret-protected
 * `sync` mutations, and every Convex document keeps its PostgreSQL uuid in
 * `legacyId` so both stores can be joined at any time.
 *
 * All timestamps are epoch milliseconds (numbers) so clients can use them
 * directly without parsing.
 */

const workerSkill = v.object({
  serviceId: v.string(),
  serviceName: v.optional(v.string()),
  serviceSlug: v.optional(v.string()),
  isActive: v.boolean(),
  yearsExperience: v.number(),
});

export default defineSchema({
  /** Worker directory projection. `legacyId` is the PostgreSQL workers.id. */
  workers: defineTable({
    legacyId: v.string(),
    userId: v.string(),
    fullName: v.optional(v.string()),
    city: v.optional(v.string()),
    kycStatus: v.string(),
    kycReason: v.optional(v.string()),
    ratingAvg: v.number(),
    ratingCount: v.number(),
    jobsCompleted: v.number(),
    status: v.string(),
    skills: v.array(workerSkill),
    /** Flattened for the matching query (Convex indexes cannot index arrays). */
    serviceIds: v.array(v.string()),
    updatedAt: v.number(),
  })
    .index('by_legacy_id', ['legacyId'])
    .index('by_user_id', ['userId'])
    .index('by_status', ['status']),

  /**
   * Live worker presence + location. One row per worker. The matching query
   * only reads this table, so it carries the worker facts it needs.
   *
   * `latBucket` = floor(lat * 10) — a cheap 0.1° (~11 km) bucket that lets the
   * query use an index range instead of scanning every online worker.
   */
  workerLocations: defineTable({
    workerId: v.string(),
    workerUserId: v.string(),
    fullName: v.optional(v.string()),
    city: v.optional(v.string()),
    lat: v.number(),
    lng: v.number(),
    latBucket: v.number(),
    label: v.optional(v.string()),
    placeId: v.optional(v.string()),
    placeKind: v.optional(v.string()),
    area: v.optional(v.string()),
    source: v.string(),
    isOnline: v.boolean(),
    /** Denormalized matching facts (kept in sync by sync.upsertWorker). */
    kycStatus: v.string(),
    workerStatus: v.string(),
    ratingAvg: v.number(),
    ratingCount: v.number(),
    serviceIds: v.array(v.string()),
    currentJobId: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index('by_worker_id', ['workerId'])
    .index('by_worker_user_id', ['workerUserId'])
    .index('by_online_lat', ['isOnline', 'latBucket'])
    .index('by_online_updated', ['isOnline', 'updatedAt']),

  /** Customer request projection (R03). */
  requests: defineTable({
    legacyId: v.string(),
    customerId: v.string(),
    customerName: v.optional(v.string()),
    serviceId: v.string(),
    serviceName: v.optional(v.string()),
    serviceSlug: v.optional(v.string()),
    title: v.string(),
    description: v.optional(v.string()),
    photos: v.array(v.string()),
    answers: v.record(v.string(), v.string()),
    addressId: v.optional(v.string()),
    addressLabel: v.optional(v.string()),
    addressLine1: v.optional(v.string()),
    addressLine2: v.optional(v.string()),
    addressCity: v.optional(v.string()),
    addressPincode: v.optional(v.string()),
    lat: v.number(),
    lng: v.number(),
    status: v.string(),
    radiusKm: v.number(),
    cancellationReason: v.optional(v.string()),
    directWorkerId: v.optional(v.string()),
    directWorkerUserId: v.optional(v.string()),
    offerCount: v.number(),
    expiresAt: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_legacy_id', ['legacyId'])
    .index('by_customer_status', ['customerId', 'status'])
    .index('by_customer_created', ['customerId', 'createdAt'])
    .index('by_status_expires', ['status', 'expiresAt'])
    .index('by_status_created', ['status', 'createdAt']),

  /**
   * Offer projection (R08/R09). The request context is denormalized so the
   * worker inbox is a single indexed read that updates live as offers arrive.
   */
  requestOffers: defineTable({
    legacyId: v.string(),
    requestLegacyId: v.string(),
    requestTitle: v.string(),
    requestDescription: v.optional(v.string()),
    requestPhotos: v.array(v.string()),
    requestAnswers: v.record(v.string(), v.string()),
    serviceId: v.string(),
    serviceName: v.optional(v.string()),
    serviceSlug: v.optional(v.string()),
    customerId: v.string(),
    customerName: v.optional(v.string()),
    workerId: v.string(),
    workerUserId: v.string(),
    status: v.string(),
    distanceM: v.optional(v.number()),
    sentAt: v.number(),
    respondedAt: v.optional(v.number()),
    expiresAt: v.number(),
    directWorkerId: v.optional(v.string()),
    lat: v.number(),
    lng: v.number(),
    addressLabel: v.optional(v.string()),
    addressLine1: v.optional(v.string()),
    addressLine2: v.optional(v.string()),
    addressCity: v.optional(v.string()),
    addressPincode: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index('by_legacy_id', ['legacyId'])
    .index('by_worker_user_status', ['workerUserId', 'status'])
    .index('by_worker_user_sent', ['workerUserId', 'sentAt'])
    .index('by_request', ['requestLegacyId'])
    .index('by_request_worker', ['requestLegacyId', 'workerId']),

  /** Job projection (J01–J09). */
  jobs: defineTable({
    legacyId: v.string(),
    requestLegacyId: v.string(),
    customerId: v.string(),
    customerName: v.optional(v.string()),
    customerImage: v.optional(v.string()),
    workerId: v.string(),
    workerUserId: v.string(),
    workerName: v.optional(v.string()),
    serviceId: v.string(),
    serviceName: v.optional(v.string()),
    serviceSlug: v.optional(v.string()),
    status: v.string(),
    quotePaisa: v.optional(v.number()),
    quoteNote: v.optional(v.string()),
    quoteDurationMin: v.optional(v.number()),
    labourPaisa: v.optional(v.number()),
    materialsPaisa: v.optional(v.number()),
    paymentMethod: v.optional(v.string()),
    cancelledReason: v.optional(v.string()),
    requestTitle: v.optional(v.string()),
    requestDescription: v.optional(v.string()),
    requestPhotos: v.array(v.string()),
    requestAnswers: v.record(v.string(), v.string()),
    lat: v.optional(v.number()),
    lng: v.optional(v.number()),
    addressLabel: v.optional(v.string()),
    addressLine1: v.optional(v.string()),
    addressLine2: v.optional(v.string()),
    addressCity: v.optional(v.string()),
    addressPincode: v.optional(v.string()),
    quoteExpiresAt: v.optional(v.number()),
    startedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_legacy_id', ['legacyId'])
    .index('by_request', ['requestLegacyId'])
    .index('by_customer_status', ['customerId', 'status'])
    .index('by_customer_created', ['customerId', 'createdAt'])
    .index('by_worker_user_status', ['workerUserId', 'status'])
    .index('by_worker_user_created', ['workerUserId', 'createdAt'])
    .index('by_worker_status', ['workerId', 'status']),

  /** Immutable status timeline (J06). `legacyId` is the bigserial as text. */
  jobStatusEvents: defineTable({
    legacyId: v.string(),
    jobLegacyId: v.string(),
    fromStatus: v.optional(v.string()),
    toStatus: v.string(),
    actorType: v.string(),
    actorId: v.optional(v.string()),
    metadata: v.record(v.string(), v.any()),
    createdAt: v.number(),
  })
    .index('by_legacy_id', ['legacyId'])
    .index('by_job_created', ['jobLegacyId', 'createdAt']),

  /** Per-job chat (RT06). */
  chatMessages: defineTable({
    legacyId: v.string(),
    jobLegacyId: v.string(),
    senderId: v.string(),
    text: v.string(),
    readAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index('by_legacy_id', ['legacyId'])
    .index('by_job_created', ['jobLegacyId', 'createdAt'])
    .index('by_job_sender', ['jobLegacyId', 'senderId']),

  /** In-app notification inbox (RT02). */
  notifications: defineTable({
    legacyId: v.string(),
    userId: v.string(),
    type: v.string(),
    title: v.string(),
    body: v.optional(v.string()),
    data: v.record(v.string(), v.any()),
    readAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index('by_legacy_id', ['legacyId'])
    .index('by_user_created', ['userId', 'createdAt'])
    .index('by_user_read', ['userId', 'readAt']),

  /** Admin broadcast history (A06). */
  broadcasts: defineTable({
    legacyId: v.string(),
    audience: v.string(),
    city: v.optional(v.string()),
    serviceId: v.optional(v.string()),
    title: v.string(),
    body: v.string(),
    type: v.string(),
    recipientCount: v.number(),
    createdAt: v.number(),
  })
    .index('by_legacy_id', ['legacyId'])
    .index('by_audience_created', ['audience', 'createdAt']),

  /** App presence heartbeat (customer + worker sessions). */
  presence: defineTable({
    userId: v.string(),
    role: v.string(),
    lastSeenAt: v.number(),
    platform: v.optional(v.string()),
    appVersion: v.optional(v.string()),
    currentJobId: v.optional(v.string()),
  })
    .index('by_user_id', ['userId'])
    .index('by_last_seen', ['lastSeenAt']),
});
