import 'reflect-metadata';
import { Injectable } from '@nestjs/common';
import {
  and,
  desc,
  eq,
  getTableColumns,
  gt,
  isNull,
  lte,
  or,
  sql,
} from 'drizzle-orm';
import { z } from 'zod';
import { DrizzleService } from '../db/drizzle.service';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import { offers, services } from '../db/index';
import { AuditService } from '../audit/audit.service';
import { StorageService } from '../storage/storage.service';
import { NotFoundError, ValidationError } from '../common/errors';
import { parseOrThrow } from '../common/validation';
import {
  OFFER_ADMIN_LIST_MAX,
  OFFER_BANNER_TRANSFORMATION,
  OFFER_CTA_TYPES,
  OFFER_FEED_LIMIT_DEFAULT,
  OFFER_ICON_TRANSFORMATION,
  OFFER_LAYOUTS,
  OFFER_PLACEMENTS,
  OFFER_THEMES,
  assertOfferWindow,
  clampOfferLimit,
  isOfferCtaType,
  normalizeCtaFields,
  normalizeNullableText,
  toAdminOffer,
  toPublicOffer,
  type OfferCtaType,
  type OfferPlacement,
  type OfferRow,
  type PublicOffer,
} from './offers.model';

type Db = NodePgDatabase<typeof schema>;

export const OFFER_EVENT_TYPES = ['impression', 'click'] as const;
export type OfferEventType = (typeof OFFER_EVENT_TYPES)[number];

const nullableText = (max: number) =>
  z.string().trim().max(max).nullable().optional();

const bannerKey = z
  .string()
  .trim()
  .max(500)
  .nullable()
  .optional()
  .refine(
    (value) => !value || /^\/?offer-banners\//.test(value),
    'Banner must be uploaded through the offer banner uploader',
  );

const iconKey = z
  .string()
  .trim()
  .max(500)
  .nullable()
  .optional()
  .refine(
    (value) => !value || /^\/?offer-icons\//.test(value),
    'Icon must be uploaded through the offer icon uploader',
  );

const eventSchema = z.object({
  type: z.enum(OFFER_EVENT_TYPES),
});

const feedQuerySchema = z.object({
  placement: z.enum(OFFER_PLACEMENTS).default('home'),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(10)
    .default(OFFER_FEED_LIMIT_DEFAULT),
});

const ctaFields = {
  ctaType: z.enum(OFFER_CTA_TYPES).optional(),
  ctaLabel: nullableText(24),
  serviceId: z.string().uuid().nullable().optional(),
  ctaUrl: z.string().trim().max(500).nullable().optional(),
};

/** Full create body. `layout`, `placement`, `theme` carry defaults. */
export const createOfferSchema = z.object({
  layout: z.enum(OFFER_LAYOUTS).default('composed'),
  placement: z.enum(OFFER_PLACEMENTS).default('home'),
  title: z.string().trim().min(1).max(80),
  subtitle: nullableText(140),
  badge: nullableText(24),
  code: z
    .string()
    .trim()
    .max(24)
    .regex(
      /^[A-Za-z0-9_-]*$/,
      'Use letters, numbers, dashes or underscores only',
    )
    .nullable()
    .optional(),
  theme: z.enum(OFFER_THEMES).default('violet'),
  imageKey: bannerKey,
  iconKey: iconKey,
  captionVisible: z.boolean().optional(),
  ...ctaFields,
  priority: z.number().int().min(0).max(999).optional(),
  isActive: z.boolean().optional(),
  startsAt: z.coerce.date().optional(),
  // `null` must be tried before `z.coerce.date()` — coercing null yields the
  // Unix epoch, which would look like a real (past) end date.
  endsAt: z.union([z.null(), z.coerce.date()]).optional(),
});

/** Every field optional; cross-field rules run against the merged row. */
export const updateOfferSchema = z.object({
  layout: z.enum(OFFER_LAYOUTS).optional(),
  placement: z.enum(OFFER_PLACEMENTS).optional(),
  title: z.string().trim().min(1).max(80).optional(),
  subtitle: nullableText(140),
  badge: nullableText(24),
  code: z
    .string()
    .trim()
    .max(24)
    .regex(
      /^[A-Za-z0-9_-]*$/,
      'Use letters, numbers, dashes or underscores only',
    )
    .nullable()
    .optional(),
  theme: z.enum(OFFER_THEMES).optional(),
  imageKey: bannerKey,
  iconKey: iconKey,
  captionVisible: z.boolean().optional(),
  ...ctaFields,
  priority: z.number().int().min(0).max(999).optional(),
  isActive: z.boolean().optional(),
  startsAt: z.coerce.date().optional(),
  // See the create schema: null must win over date coercion.
  endsAt: z.union([z.null(), z.coerce.date()]).optional(),
});

export type CreateOfferInput = z.infer<typeof createOfferSchema>;

interface JoinedOfferRow extends OfferRow {
  serviceName: string | null;
  ctaServiceActive: boolean | null;
}

/**
 * Admin-managed home offers.
 *
 * Public reads only return published, in-window rows; admin reads return
 * everything plus derived status so drafts and schedules are visible.
 * Counters are incremented atomically by the public event endpoint.
 */
@Injectable()
export class OffersService {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  private db(): Db {
    return this.drizzle.get();
  }

  // --- Public ---------------------------------------------------------

  parseFeedQuery(query: { placement?: unknown; limit?: unknown }): {
    placement: OfferPlacement;
    limit: number;
  } {
    const parsed = parseOrThrow(feedQuerySchema, {
      placement: query.placement,
      limit: query.limit,
    });
    return {
      placement: parsed.placement,
      limit: clampOfferLimit(parsed.limit),
    };
  }

  async publicFeed(
    placement: OfferPlacement,
    limit = OFFER_FEED_LIMIT_DEFAULT,
  ): Promise<PublicOffer[]> {
    const now = new Date();
    const rows = await this.db()
      .select({
        ...getTableColumns(offers),
        ctaServiceActive: services.isActive,
      })
      .from(offers)
      .leftJoin(services, eq(offers.serviceId, services.id))
      .where(
        and(
          eq(offers.isActive, true),
          eq(offers.placement, placement),
          lte(offers.startsAt, now),
          or(isNull(offers.endsAt), gt(offers.endsAt, now)),
        ),
      )
      .orderBy(desc(offers.priority), desc(offers.createdAt))
      .limit(clampOfferLimit(limit));

    return rows.map(({ ctaServiceActive, ...row }) =>
      toPublicOffer(row, {
        imageUrl: this.imageUrl(row.imageKey),
        iconUrl: this.iconUrl(row.iconKey),
        ctaServiceActive: ctaServiceActive ?? null,
      }),
    );
  }

  /** Atomic counter update. `204` from the controller; 404 for unknown ids. */
  async recordEvent(id: string, type: OfferEventType): Promise<void> {
    const rows = await this.db()
      .update(offers)
      .set(
        type === 'impression'
          ? { impressions: sql`${offers.impressions} + 1` }
          : { clicks: sql`${offers.clicks} + 1` },
      )
      .where(eq(offers.id, id))
      .returning({ id: offers.id });

    if (!rows[0]) throw new NotFoundError('Offer not found');
  }

  // --- Admin ----------------------------------------------------------

  async adminList(): Promise<Record<string, unknown>[]> {
    const rows = await this.db()
      .select({
        ...getTableColumns(offers),
        serviceName: services.name,
        ctaServiceActive: services.isActive,
      })
      .from(offers)
      .leftJoin(services, eq(offers.serviceId, services.id))
      .orderBy(desc(offers.priority), desc(offers.createdAt))
      .limit(OFFER_ADMIN_LIST_MAX);

    return rows.map(({ serviceName, ctaServiceActive, ...row }) =>
      this.toAdmin(row, {
        serviceName: serviceName ?? null,
        ctaServiceActive: ctaServiceActive ?? null,
      }),
    );
  }

  async adminGetOne(id: string): Promise<Record<string, unknown>> {
    const row = await this.findJoined(id);
    const { serviceName, ctaServiceActive, ...offer } = row;
    return this.toAdmin(offer, {
      serviceName: serviceName ?? null,
      ctaServiceActive: ctaServiceActive ?? null,
    });
  }

  async adminCreate(
    input: unknown,
    actorId: string,
  ): Promise<Record<string, unknown>> {
    const dto = parseOrThrow(createOfferSchema, input);
    const startsAt = dto.startsAt ?? new Date();
    const endsAt = dto.endsAt ?? null;

    assertOfferWindow(startsAt, endsAt);
    if (dto.layout === 'image' && !dto.imageKey) {
      throw new ValidationError('A banner image is required', [
        { field: 'imageKey', message: 'Upload a banner image' },
      ]);
    }

    const cta = normalizeCtaFields({
      ctaType: dto.ctaType ?? 'none',
      ctaLabel: dto.ctaLabel,
      serviceId: dto.serviceId,
      ctaUrl: dto.ctaUrl,
    });
    await this.assertServiceExists(cta.serviceId);

    const rows = await this.db()
      .insert(offers)
      .values({
        layout: dto.layout,
        placement: dto.placement,
        title: dto.title,
        subtitle: normalizeNullableText(dto.subtitle),
        badge: normalizeNullableText(dto.badge),
        code: normalizeCode(dto.code),
        theme: dto.theme,
        imageKey: normalizeNullableText(dto.imageKey),
        iconKey: normalizeNullableText(dto.iconKey),
        captionVisible: dto.captionVisible ?? true,
        ctaType: cta.ctaType,
        ctaLabel: cta.ctaLabel,
        serviceId: cta.serviceId,
        ctaUrl: cta.ctaUrl,
        priority: dto.priority ?? 0,
        isActive: dto.isActive ?? true,
        startsAt,
        endsAt,
        createdBy: actorId,
      })
      .returning({ id: offers.id });

    const id = rows[0]!.id;
    await this.audit.record({
      actorId,
      action: 'offer.created',
      entityType: 'offer',
      entityId: id,
      metadata: {
        title: dto.title,
        layout: dto.layout,
        isActive: dto.isActive ?? true,
      },
    });

    return this.adminGetOne(id);
  }

  async adminUpdate(
    id: string,
    input: unknown,
    actorId: string,
  ): Promise<Record<string, unknown>> {
    const existing = await this.rawGet(id);
    const dto = parseOrThrow(updateOfferSchema, input);
    const patch = pruneUndefined(dto);

    if (Object.keys(patch).length === 0) {
      throw new ValidationError('Nothing to update');
    }

    const merged: OfferRow = { ...existing };

    if (dto.title !== undefined) merged.title = dto.title;
    if (dto.layout !== undefined) merged.layout = dto.layout;
    if (dto.placement !== undefined) merged.placement = dto.placement;
    if (dto.theme !== undefined) merged.theme = dto.theme;
    if (dto.subtitle !== undefined) {
      merged.subtitle = normalizeNullableText(dto.subtitle);
    }
    if (dto.badge !== undefined)
      merged.badge = normalizeNullableText(dto.badge);
    if (dto.code !== undefined) merged.code = normalizeCode(dto.code);
    if (dto.imageKey !== undefined) {
      merged.imageKey = normalizeNullableText(dto.imageKey);
    }
    if (dto.iconKey !== undefined) {
      merged.iconKey = normalizeNullableText(dto.iconKey);
    }
    if (dto.captionVisible !== undefined) {
      merged.captionVisible = dto.captionVisible;
    }
    if (dto.ctaType !== undefined) merged.ctaType = dto.ctaType;
    if (dto.ctaLabel !== undefined) {
      merged.ctaLabel = normalizeNullableText(dto.ctaLabel);
    }
    if (dto.serviceId !== undefined) merged.serviceId = dto.serviceId;
    if (dto.ctaUrl !== undefined) merged.ctaUrl = dto.ctaUrl;
    if (dto.priority !== undefined) merged.priority = dto.priority;
    if (dto.isActive !== undefined) merged.isActive = dto.isActive;
    if (dto.startsAt !== undefined) merged.startsAt = dto.startsAt;
    if (dto.endsAt !== undefined) merged.endsAt = dto.endsAt;

    assertOfferWindow(merged.startsAt, merged.endsAt);
    if (merged.layout === 'image' && !merged.imageKey) {
      throw new ValidationError('A banner image is required', [
        { field: 'imageKey', message: 'Upload a banner image' },
      ]);
    }

    const ctaType: OfferCtaType = isOfferCtaType(merged.ctaType)
      ? merged.ctaType
      : 'none';
    const cta = normalizeCtaFields({
      ctaType,
      ctaLabel: merged.ctaLabel,
      serviceId: merged.serviceId,
      ctaUrl: merged.ctaUrl,
    });
    await this.assertServiceExists(cta.serviceId);

    await this.db()
      .update(offers)
      .set({
        ...(dto.title !== undefined ? { title: dto.title } : {}),
        ...(dto.layout !== undefined ? { layout: dto.layout } : {}),
        ...(dto.placement !== undefined ? { placement: dto.placement } : {}),
        ...(dto.theme !== undefined ? { theme: dto.theme } : {}),
        ...(dto.subtitle !== undefined ? { subtitle: merged.subtitle } : {}),
        ...(dto.badge !== undefined ? { badge: merged.badge } : {}),
        ...(dto.code !== undefined ? { code: merged.code } : {}),
        ...(dto.imageKey !== undefined ? { imageKey: merged.imageKey } : {}),
        ...(dto.iconKey !== undefined ? { iconKey: merged.iconKey } : {}),
        ...(dto.captionVisible !== undefined
          ? { captionVisible: dto.captionVisible }
          : {}),
        ...(dto.priority !== undefined ? { priority: dto.priority } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        ...(dto.startsAt !== undefined ? { startsAt: dto.startsAt } : {}),
        ...(dto.endsAt !== undefined ? { endsAt: dto.endsAt } : {}),
        // Always rewrite the CTA atomically so a type change cannot leave a
        // stale target behind.
        ctaType: cta.ctaType,
        ctaLabel: cta.ctaLabel,
        serviceId: cta.serviceId,
        ctaUrl: cta.ctaUrl,
      })
      .where(eq(offers.id, id));

    await this.audit.record({
      actorId,
      action: 'offer.updated',
      entityType: 'offer',
      entityId: id,
      metadata: { changed: Object.keys(patch) },
    });

    return this.adminGetOne(id);
  }

  async adminRemove(id: string, actorId: string): Promise<{ id: string }> {
    const existing = await this.rawGet(id);
    await this.db().delete(offers).where(eq(offers.id, id));
    await this.audit.record({
      actorId,
      action: 'offer.deleted',
      entityType: 'offer',
      entityId: id,
      metadata: {
        title: existing.title,
        layout: existing.layout,
        impressions: existing.impressions,
        clicks: existing.clicks,
      },
    });
    return { id };
  }

  parseEvent(input: unknown): { type: OfferEventType } {
    return parseOrThrow(eventSchema, input);
  }

  // --- Internals ------------------------------------------------------

  private async findJoined(id: string): Promise<JoinedOfferRow> {
    const rows = await this.db()
      .select({
        ...getTableColumns(offers),
        serviceName: services.name,
        ctaServiceActive: services.isActive,
      })
      .from(offers)
      .leftJoin(services, eq(offers.serviceId, services.id))
      .where(eq(offers.id, id))
      .limit(1);

    const row = rows[0];
    if (!row) throw new NotFoundError('Offer not found');
    return row;
  }

  private async rawGet(id: string): Promise<OfferRow> {
    const rows = await this.db()
      .select()
      .from(offers)
      .where(eq(offers.id, id))
      .limit(1);

    const row = rows[0];
    if (!row) throw new NotFoundError('Offer not found');
    return row;
  }

  private async assertServiceExists(serviceId: string | null): Promise<void> {
    if (!serviceId) return;
    const row = await this.db()
      .select({ id: services.id })
      .from(services)
      .where(eq(services.id, serviceId))
      .limit(1)
      .then((rows) => rows[0]);
    if (!row) {
      throw new ValidationError('Service not found', [
        { field: 'serviceId', message: 'Choose an existing service' },
      ]);
    }
  }

  private imageUrl(key: string | null): string | null {
    return key
      ? this.storage.transformationUrl(key, OFFER_BANNER_TRANSFORMATION)
      : null;
  }

  private iconUrl(key: string | null): string | null {
    return key
      ? this.storage.transformationUrl(key, OFFER_ICON_TRANSFORMATION)
      : null;
  }

  private toAdmin(
    row: OfferRow,
    extra: { serviceName: string | null; ctaServiceActive: boolean | null },
  ): Record<string, unknown> {
    return toAdminOffer(row, {
      imageUrl: this.imageUrl(row.imageKey),
      iconUrl: this.iconUrl(row.iconKey),
      serviceName: extra.serviceName,
      ctaServiceActive: extra.ctaServiceActive,
    });
  }
}

function normalizeCode(value: string | null | undefined): string | null {
  const normalized = normalizeNullableText(value);
  return normalized ? normalized.toUpperCase() : null;
}

function pruneUndefined<T extends Record<string, unknown>>(
  value: T,
): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as Partial<T>;
}
