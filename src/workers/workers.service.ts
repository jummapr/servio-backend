import 'reflect-metadata';
import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DrizzleService } from '../db/drizzle.service';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import {
  addresses,
  kycDocuments,
  payoutBanks,
  payouts,
  requestOffers,
  requests,
  user,
  workerLocations,
  workerSkills,
  workerDues,
  workers,
  services,
} from '../db/index';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../common/errors';
import { CryptoService } from '../common/crypto.service';

type Db = NodePgDatabase<typeof schema>;

export const registerWorkerSchema = z.object({
  fullName: z.string().trim().min(1).max(120),
  city: z.string().trim().min(1).max(80),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  skillServiceIds: z.array(z.string().uuid()).min(1).max(10),
});

export type RegisterWorkerInput = z.infer<typeof registerWorkerSchema>;

export const addSkillSchema = z.object({
  serviceId: z.string().uuid(),
  yearsExperience: z.number().int().min(0).max(80).default(0),
});

export const setSkillsSchema = z.object({
  serviceIds: z.array(z.string().uuid()).min(1).max(10),
});

export const KYC_DOC_TYPES = [
  'aadhaar_front',
  'aadhaar_back',
  'face_photo',
  'pan',
] as const;
export type KycDocType = (typeof KYC_DOC_TYPES)[number];

export const saveKycDocSchema = z.object({
  docType: z.enum(KYC_DOC_TYPES),
  objectKey: z.string().trim().min(1).max(500),
});

export const saveBankSchema = z.object({
  accountHolder: z.string().trim().min(1).max(120),
  bankName: z.string().trim().min(1).max(120),
  accountNumber: z
    .string()
    .trim()
    .min(9)
    .max(18)
    .regex(/^\d+$/, 'account number must be digits only'),
  ifsc: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'invalid IFSC code'),
});

export type SaveBankInput = z.infer<typeof saveBankSchema>;

export const PLACE_KINDS = [
  'locality',
  'society',
  'building',
  'landmark',
] as const;
export type PlaceKind = (typeof PLACE_KINDS)[number];

/**
 * Presence: availability plus the point matching searches around.
 *
 * Going online needs a point, because a worker with no coordinates cannot be
 * ranked against a request. Going offline may carry one too: changing the
 * working area while offline has to persist the new centre for the next time
 * the worker goes online.
 *
 * `source` decides whether the 90s heartbeat may move the point. A manual
 * directory selection is pinned (`manual`); a live fix (`gps`, the default)
 * keeps following the device.
 */
export const presenceSchema = z
  .object({
    online: z.boolean(),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
    label: z.string().trim().min(1).max(160).optional(),
    placeId: z.string().trim().min(1).max(64).optional(),
    placeKind: z.enum(PLACE_KINDS).optional(),
    area: z.string().trim().min(1).max(120).nullable().optional(),
    source: z.enum(['gps', 'manual']).optional(),
  })
  .refine((value) => (value.lat === undefined) === (value.lng === undefined), {
    message: 'lat and lng must be sent together',
    path: ['lat'],
  })
  .refine(
    (value) =>
      !value.online || (value.lat !== undefined && value.lng !== undefined),
    {
      message: 'lat and lng are required when going online',
      path: ['lat'],
    },
  );

export type PresenceBody = z.infer<typeof presenceSchema>;

/**
 * Heartbeat payload: an optional live fix. Sending no coordinates only
 * refreshes presence freshness (useful when the worker pinned a manual area
 * or the OS denied location permission).
 */
export const heartbeatSchema = z
  .object({
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
  })
  .refine((value) => (value.lat === undefined) === (value.lng === undefined), {
    message: 'lat and lng must be sent together',
    path: ['lat'],
  });

export type HeartbeatBody = z.infer<typeof heartbeatSchema>;

/**
 * Phase 2 worker API (W01-lite + Section of R08/R09).
 *
 * `register` creates the worker directory row and sets pending KYC (real KYC
 * docs/review land in Phase 3 — a worker becomes matchable once an admin
 * approves KYC). `presence` toggles online + location, which is what the
 * candidate provider reads. `offers` is the worker's incoming-request inbox.
 */
@Injectable()
export class WorkersService {
  private readonly logger = new Logger(WorkersService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly crypto: CryptoService,
  ) {}

  private db(): Db {
    return this.drizzle.get();
  }

  async register(userId: string, input: RegisterWorkerInput) {
    const dto = parseOrThrow(registerWorkerSchema, input);
    const existing = await this.db()
      .select({ id: workers.id })
      .from(workers)
      .where(eq(workers.userId, userId))
      .limit(1)
      .then((rows) => rows[0]);
    if (existing) throw new ConflictError('Worker already registered');

    // A-H4 fix: validate ALL skillServiceIds, not just [0]. Deduplicate first.
    const uniqueSkillIds = [...new Set(dto.skillServiceIds)];
    const matched = await this.db()
      .select({ id: services.id, isActive: services.isActive })
      .from(services)
      .where(inArray(services.id, uniqueSkillIds));
    const byId = new Map(matched.map((r) => [r.id, r]));
    const invalid = uniqueSkillIds.filter((id) => {
      const row = byId.get(id);
      return !row || !row.isActive;
    });
    if (invalid.length > 0) {
      throw new ValidationError(
        'One or more selected services are no longer available. Please refresh and try again.',
        [
          {
            field: 'skillServiceIds',
            message: `service does not exist or is inactive: ${invalid.join(', ')}`,
          },
        ],
      );
    }

    return this.db().transaction(async (tx) => {
      const [worker] = await tx
        .insert(workers)
        .values({ userId, fullName: dto.fullName, city: dto.city })
        .returning();
      if (!worker) throw new Error('worker insert failed');
      await tx.insert(workerSkills).values(
        uniqueSkillIds.map((serviceId) => ({
          workerId: worker.id,
          serviceId,
          yearsExperience: 0,
          isActive: true,
        })),
      );
      if (dto.lat !== undefined && dto.lng !== undefined) {
        await tx.insert(workerLocations).values({
          workerId: worker.id,
          lat: dto.lat,
          lng: dto.lng,
          isOnline: false,
        });
      }
      // The account role is what routes `/wallet`, `/payouts` and RBAC to the
      // worker side. Sign-up starts everyone as `customer`, so registering as a
      // worker must promote it — otherwise earnings are written to the worker
      // wallet but the app reads the (empty) customer wallet. Never demote an
      // admin.
      await tx
        .update(user)
        .set({ role: 'worker' })
        .where(
          and(
            eq(user.id, userId),
            sql`coalesce(${user.role}, 'customer') <> 'admin'`,
          ),
        );
      // Phone-signup accounts carry their number as the auth `name`
      // ("+91…"). Replace that placeholder with the registered pro name so
      // the account name and `workers.full_name` start out identical —
      // otherwise the two drift apart the first time either side is edited.
      await tx
        .update(user)
        .set({ name: dto.fullName })
        .where(
          and(
            eq(user.id, userId),
            sql`coalesce(${user.name}, '') like '+%'`,
          ),
        );
      return { worker };
    });
  }

  async addSkill(userId: string, input: unknown) {
    const dto = parseOrThrow(addSkillSchema, input);
    const worker = await this.requireWorker(userId);
    const service = await this.db()
      .select({ id: services.id, isActive: services.isActive })
      .from(services)
      .where(eq(services.id, dto.serviceId))
      .limit(1)
      .then((rows) => rows[0]);
    if (!service || !service.isActive) {
      throw new NotFoundError('Service not found');
    }
    try {
      const rows = await this.db()
        .insert(workerSkills)
        .values({
          workerId: worker.id,
          serviceId: dto.serviceId,
          yearsExperience: dto.yearsExperience,
          isActive: true,
        })
        .returning();
      return rows[0]!;
    } catch {
      throw new ConflictError('Skill already added');
    }
  }

  /**
   * Replace the worker's offered services in one call.
   *
   * `register` only ever inserts the first set, and `addSkill` only ever adds —
   * neither can turn a selection off, so a worker cannot un-offer a service they
   * no longer do. This reconciles the stored set against the requested one:
   * removed skills are deleted (keeping the row would keep them matchable),
   * added skills are inserted, and untouched rows keep their `yearsExperience`.
   * Returns the same dashboard shape as `GET /me` so the client can cache it.
   */
  async setSkills(userId: string, input: unknown) {
    const dto = parseOrThrow(setSkillsSchema, input);
    const worker = await this.requireWorker(userId);
    const uniqueSkillIds = [...new Set(dto.serviceIds)];

    const matched = await this.db()
      .select({ id: services.id, isActive: services.isActive })
      .from(services)
      .where(inArray(services.id, uniqueSkillIds));
    const byId = new Map(matched.map((r) => [r.id, r]));
    const invalid = uniqueSkillIds.filter((id) => {
      const row = byId.get(id);
      return !row || !row.isActive;
    });
    if (invalid.length > 0) {
      throw new ValidationError(
        'One or more selected services are no longer available. Please refresh and try again.',
        [
          {
            field: 'serviceIds',
            message: `service does not exist or is inactive: ${invalid.join(', ')}`,
          },
        ],
      );
    }

    await this.db().transaction(async (tx) => {
      const existing = await tx
        .select({ serviceId: workerSkills.serviceId })
        .from(workerSkills)
        .where(eq(workerSkills.workerId, worker.id));
      const existingIds = new Set(existing.map((r) => r.serviceId));

      const toAdd = uniqueSkillIds.filter((id) => !existingIds.has(id));
      const toRemove = [...existingIds].filter(
        (id) => !uniqueSkillIds.includes(id),
      );

      if (toRemove.length > 0) {
        await tx
          .delete(workerSkills)
          .where(
            and(
              eq(workerSkills.workerId, worker.id),
              inArray(workerSkills.serviceId, toRemove),
            ),
          );
      }
      if (toAdd.length > 0) {
        await tx.insert(workerSkills).values(
          toAdd.map((serviceId) => ({
            workerId: worker.id,
            serviceId,
            yearsExperience: 0,
            isActive: true,
          })),
        );
      }

      // Skills are replaced by delete+insert, and the Convex trigger only sees
      // the surviving rows. Touch the worker so the projection rebuilds its
      // full skills arrays (including removals) from the committed state.
      if (toAdd.length > 0 || toRemove.length > 0) {
        await tx
          .update(workers)
          .set({ updatedAt: new Date() })
          .where(eq(workers.id, worker.id));
      }
    });

    return this.me(userId);
  }

  async me(userId: string) {
    const worker = await this.requireWorker(userId);
    const location = await this.db()
      .select()
      .from(workerLocations)
      .where(eq(workerLocations.workerId, worker.id))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    const skills = await this.db()
      .select({
        serviceId: workerSkills.serviceId,
        yearsExperience: workerSkills.yearsExperience,
        isActive: workerSkills.isActive,
      })
      .from(workerSkills)
      .where(eq(workerSkills.workerId, worker.id));
    const kyc = await this.db()
      .select()
      .from(kycDocuments)
      .where(eq(kycDocuments.workerId, worker.id))
      .orderBy(desc(kycDocuments.createdAt));
    const bank = await this.db()
      .select()
      .from(payoutBanks)
      .where(eq(payoutBanks.workerId, worker.id))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    const due = await this.db()
      .select()
      .from(workerDues)
      .where(eq(workerDues.workerId, worker.id))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    return {
      ...worker,
      location,
      skills,
      documents: kyc,
      bank: bank ? this.toBankView(bank) : null,
      dues: { duesPaisa: due?.duesPaisa ?? 0 },
    };
  }

  /**
   * Project a stored payout bank for the dashboard.
   *
   * The account number is PII encrypted at rest with `ENCRYPTION_KEY`. A row
   * encrypted under a *different* key — e.g. written by a dev server before
   * `ENCRYPTION_KEY` existed, into the same database production later reads —
   * makes `decrypt` throw ("Unsupported state or unable to authenticate data").
   * Letting that escape 500s `GET /worker/me`, which takes the whole worker app
   * down. Degrade to a mask-only view instead: the bank's identity still shows,
   * and the worker re-saving the account re-encrypts it under the current key.
   */
  private toBankView(bank: typeof payoutBanks.$inferSelect) {
    let accountNumberMasked = '••••';
    try {
      accountNumberMasked = this.crypto.maskAccountNumber(
        this.crypto.decrypt(bank.accountNumberEnc),
      );
    } catch {
      this.logger.warn(
        `payout bank ${bank.id} could not be decrypted with the current ENCRYPTION_KEY; ` +
          'showing a masked placeholder until the account is saved again',
      );
    }
    return {
      id: bank.id,
      accountHolder: bank.accountHolder,
      bankName: bank.bankName,
      accountNumberMasked,
      ifsc: bank.ifsc,
      isVerified: bank.isVerified,
    };
  }

  /** Toggle online/present; upsert location row (single kv per worker). */
  async setPresence(userId: string, input: PresenceBody) {
    const worker = await this.requireWorker(userId);
    const { online, lat, lng, label, placeId, placeKind, area, source } =
      parseOrThrow(presenceSchema, input);

    // No point supplied: this is a pure availability change. Coordinates and
    // any pinned area are left exactly as they were, so going offline and back
    // online cannot lose the worker's chosen working area.
    if (lat === undefined || lng === undefined) {
      await this.db()
        .update(workerLocations)
        .set({ isOnline: false, updatedAt: new Date() })
        .where(eq(workerLocations.workerId, worker.id));
      return this.me(userId);
    }

    // Publishing a point replaces the working area. A GPS point clears the
    // manual snapshot (a pinned name must not outlive its coordinates); a
    // manual selection stores the place the client picked.
    const pinned = (source ?? 'gps') === 'manual';
    const snapshot = {
      source: pinned ? 'manual' : 'gps',
      label: pinned ? (label ?? null) : null,
      placeId: pinned ? (placeId ?? null) : null,
      placeKind: pinned ? (placeKind ?? null) : null,
      area: pinned ? (area ?? null) : null,
    };

    await this.db()
      .insert(workerLocations)
      .values({
        workerId: worker.id,
        lat,
        lng,
        isOnline: online,
        ...snapshot,
      })
      .onConflictDoUpdate({
        target: workerLocations.workerId,
        set: { lat, lng, isOnline: online, ...snapshot, updatedAt: new Date() },
      });
    return this.me(userId);
  }

  /** RT05 — the location stream calls this; only works while online. */
  async updateLocationForUser(userId: string, lat: number, lng: number) {
    const worker = await this.requireWorker(userId);
    const current = await this.db()
      .select({
        isOnline: workerLocations.isOnline,
        source: workerLocations.source,
        lat: workerLocations.lat,
        lng: workerLocations.lng,
      })
      .from(workerLocations)
      .where(eq(workerLocations.workerId, worker.id))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    if (!current?.isOnline) {
      throw new ConflictError('Go online before streaming location');
    }

    // A manual working area is deliberately not a live position. The stream is
    // still how presence stays alive, so accept the event but only refresh the
    // TTL — never move the worker away from the area they pinned.
    if (current.source === 'manual') {
      await this.db()
        .update(workerLocations)
        .set({ updatedAt: new Date() })
        .where(eq(workerLocations.workerId, worker.id));
      return { lat: current.lat, lng: current.lng };
    }

    await this.db()
      .update(workerLocations)
      .set({ lat, lng, updatedAt: new Date() })
      .where(eq(workerLocations.workerId, worker.id));
    return { lat, lng };
  }

  /**
   * RT05 — presence heartbeat (worker apps send it every 30s in foreground).
   *
   * With a live fix this follows the same rules as the old location stream: a
   * manual working area never moves, a GPS fix is updated in place, and the
   * worker must be online. Without coordinates it only bumps `updated_at`,
   * which is what the 90s staleness rule (and the PostgreSQL sweeper) reads.
   * The trigger mirrors the fresh row to Convex, so matching stays live.
   */
  async heartbeat(userId: string, input: unknown) {
    const { lat, lng } = parseOrThrow(heartbeatSchema, input);
    if (lat !== undefined && lng !== undefined) {
      return this.updateLocationForUser(userId, lat, lng);
    }

    const worker = await this.requireWorker(userId);
    const rows = await this.db()
      .update(workerLocations)
      .set({ updatedAt: new Date() })
      .where(
        and(
          eq(workerLocations.workerId, worker.id),
          eq(workerLocations.isOnline, true),
        ),
      )
      .returning({ workerId: workerLocations.workerId });
    return { online: rows.length > 0 };
  }

  /**
   * R09 — the worker's inbox of offers for this request, enriched with the
   * request/service context the app needs to render an offer card (title,
   * description, photos, service name, drop-in coordinates, expiry).
   */
  async offers(userId: string, requestId?: string, limit = 50) {
    const worker = await this.requireWorker(userId);
    return this.db()
      .select({
        id: requestOffers.id,
        requestId: requestOffers.requestId,
        status: requestOffers.status,
        sentAt: requestOffers.sentAt,
        title: requests.title,
        description: requests.description,
        photos: requests.photos,
        answers: requests.answers,
        serviceId: requests.serviceId,
        serviceName: services.name,
        serviceSlug: services.slug,
        lat: requests.lat,
        lng: requests.lng,
        expiresAt: requests.expiresAt,
        createdAt: requests.createdAt,
        directWorkerId: requests.directWorkerId,
        customerName: user.name,
        customerImage: user.image,
        addressLabel: addresses.label,
        addressLine1: addresses.line1,
        addressLine2: addresses.line2,
        addressCity: addresses.city,
        addressPincode: addresses.pincode,
      })
      .from(requestOffers)
      .innerJoin(requests, eq(requestOffers.requestId, requests.id))
      .innerJoin(services, eq(requests.serviceId, services.id))
      .leftJoin(user, eq(requests.customerId, user.id))
      .leftJoin(addresses, eq(requests.addressId, addresses.id))
      .where(
        and(
          eq(requestOffers.workerId, worker.id),
          requestId ? eq(requestOffers.requestId, requestId) : undefined,
        ),
      )
      .orderBy(desc(requestOffers.sentAt))
      .limit(Math.min(Math.max(limit, 1), 100));
  }

  /** W02 — record a KYC document (presigned key from U07) as pending. */
  async addKycDocument(userId: string, input: unknown) {
    const dto = parseOrThrow(saveKycDocSchema, input);
    const worker = await this.requireWorker(userId);
    const rows = await this.db()
      .insert(kycDocuments)
      .values({
        workerId: worker.id,
        docType: dto.docType,
        objectKey: dto.objectKey,
        status: 'pending',
      })
      .returning();
    return rows[0]!;
  }

  /** W02 — the worker's own KYC documents (status per doc). */
  async listKycDocuments(userId: string) {
    const worker = await this.requireWorker(userId);
    return this.db()
      .select()
      .from(kycDocuments)
      .where(eq(kycDocuments.workerId, worker.id))
      .orderBy(desc(kycDocuments.createdAt));
  }

  /** W04 — save/update payout bank details (account number encrypted). */
  async saveBank(userId: string, input: unknown) {
    const dto = parseOrThrow(saveBankSchema, input);
    const worker = await this.requireWorker(userId);
    const encrypted = this.crypto.encrypt(dto.accountNumber);
    this.crypto.decrypt(encrypted); // fail fast on a bad key before persisting
    const rows = await this.db()
      .insert(payoutBanks)
      .values({
        workerId: worker.id,
        accountHolder: dto.accountHolder,
        bankName: dto.bankName,
        accountNumberEnc: encrypted,
        ifsc: dto.ifsc,
        isVerified: false,
      })
      .onConflictDoUpdate({
        target: payoutBanks.workerId,
        set: {
          accountHolder: dto.accountHolder,
          bankName: dto.bankName,
          accountNumberEnc: encrypted,
          ifsc: dto.ifsc,
          isVerified: false,
          updatedAt: new Date(),
        },
      })
      .returning();
    return {
      id: rows[0]!.id,
      accountHolder: rows[0]!.accountHolder,
      bankName: rows[0]!.bankName,
      accountNumberMasked: this.crypto.maskAccountNumber(dto.accountNumber),
      ifsc: rows[0]!.ifsc,
      isVerified: rows[0]!.isVerified,
    };
  }

  /** W04 — delete the worker's payout bank account. */
  async deleteBank(userId: string) {
    const worker = await this.requireWorker(userId);
    const bank = await this.db()
      .select({ id: payoutBanks.id })
      .from(payoutBanks)
      .where(eq(payoutBanks.workerId, worker.id))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    if (!bank) throw new NotFoundError('No bank account saved');
    // Money-safety: an in-flight payout points at this bank row
    // (payouts.bank_account_id, NO ACTION) — deleting it would orphan the
    // payout and break the admin queue, so block until it settles.
    const inflight = await this.db()
      .select({ id: payouts.id })
      .from(payouts)
      .where(
        and(
          eq(payouts.bankAccountId, bank.id),
          inArray(payouts.status, ['requested', 'approved']),
        ),
      )
      .limit(1)
      .then((rows) => rows[0] ?? null);
    if (inflight) {
      throw new ConflictError(
        'Cannot delete bank account while a payout is in flight — wait for it to process, or ask support',
      );
    }
    await this.db().delete(payoutBanks).where(eq(payoutBanks.id, bank.id));
    return { deleted: true };
  }

  /** W07 — current dues for the worker's dashboard (clearing is Phase 5). */
  async dues(userId: string) {
    const worker = await this.requireWorker(userId);
    const due = await this.db()
      .select()
      .from(workerDues)
      .where(eq(workerDues.workerId, worker.id))
      .limit(1)
      .then((rows) => rows[0] ?? null);
    return { duesPaisa: due?.duesPaisa ?? 0 };
  }

  private async requireWorker(userId: string) {
    const worker = await this.db()
      .select()
      .from(workers)
      .where(eq(workers.userId, userId))
      .limit(1)
      .then((rows) => rows[0]);
    if (!worker)
      throw new NotFoundError('Worker profile not found — register first');

    // Self-heal the account role. `/wallet` is role-aware, so a worker whose
    // `user.role` is still `customer` (rows created before registration
    // promoted it, or by tooling) would read the customer wallet — showing a
    // customer's top-up balance in the worker app. Registration promotes new
    // accounts; this corrects any that slipped through, and is a no-op once
    // the role is right.
    await this.db()
      .update(user)
      .set({ role: 'worker' })
      .where(
        and(
          eq(user.id, userId),
          sql`coalesce(${user.role}, 'customer') not in ('worker', 'admin')`,
        ),
      );

    return worker;
  }
}

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new ValidationError(
      'Invalid input data',
      parsed.error.issues.map((issue) => ({
        field: issue.path.join('.') || '(body)',
        message: issue.message,
      })),
    );
  }
  return parsed.data;
}
