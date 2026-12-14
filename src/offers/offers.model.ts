import 'reflect-metadata';
import { ValidationError } from '../common/errors';

/** The two supported card templates. */
export const OFFER_LAYOUTS = ['image', 'composed'] as const;
export type OfferLayout = (typeof OFFER_LAYOUTS)[number];

/** Curated, contrast-checked palettes. Keys are validated at the API edge. */
export const OFFER_THEMES = [
  'violet',
  'midnight',
  'mint',
  'amber',
  'rose',
] as const;
export type OfferTheme = (typeof OFFER_THEMES)[number];

/** Where a card sends the customer. `none` makes the card non-interactive. */
export const OFFER_CTA_TYPES = [
  'none',
  'service',
  'wallet',
  'bookings',
  'external',
] as const;
export type OfferCtaType = (typeof OFFER_CTA_TYPES)[number];

/** v1 only renders on the home screen; kept explicit for future surfaces. */
export const OFFER_PLACEMENTS = ['home'] as const;
export type OfferPlacement = (typeof OFFER_PLACEMENTS)[number];

export const OFFER_STATUSES = [
  'draft',
  'scheduled',
  'live',
  'expired',
] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];

/**
 * Canonical ImageKit crops. The home card is 2:1 on every device, so the
 * banner is delivered at exactly that ratio and the preview in the admin
 * dashboard uses the same URL — admins see the real crop before publishing.
 */
export const OFFER_BANNER_TRANSFORMATION = 'w-1200,h-600,fo-auto,q-85';
export const OFFER_ICON_TRANSFORMATION = 'w-160,h-160,fo-auto,q-90';

export const OFFER_FEED_LIMIT_DEFAULT = 5;
export const OFFER_FEED_LIMIT_MAX = 10;
export const OFFER_ADMIN_LIST_MAX = 200;

export interface OfferRow {
  id: string;
  layout: string;
  placement: string;
  title: string;
  subtitle: string | null;
  badge: string | null;
  code: string | null;
  theme: string;
  imageKey: string | null;
  iconKey: string | null;
  captionVisible: boolean;
  ctaType: string;
  ctaLabel: string | null;
  serviceId: string | null;
  ctaUrl: string | null;
  priority: number;
  isActive: boolean;
  startsAt: Date;
  endsAt: Date | null;
  impressions: number;
  clicks: number;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PublicOfferCta {
  type: OfferCtaType;
  label: string | null;
  serviceId: string | null;
  url: string | null;
}

export interface PublicOffer {
  id: string;
  layout: OfferLayout;
  title: string;
  subtitle: string | null;
  badge: string | null;
  code: string | null;
  theme: OfferTheme;
  captionVisible: boolean;
  imageUrl: string | null;
  iconUrl: string | null;
  cta: PublicOfferCta;
  endsAt: string | null;
}

export interface PublicOfferContext {
  imageUrl: string | null;
  iconUrl: string | null;
  /** `null` when the offer has no service CTA (no joined row). */
  ctaServiceActive: boolean | null;
}

export interface AdminOfferContext extends PublicOfferContext {
  serviceName: string | null;
}

export function isOfferLayout(value: unknown): value is OfferLayout {
  return (OFFER_LAYOUTS as readonly unknown[]).includes(value);
}

export function isOfferTheme(value: unknown): value is OfferTheme {
  return (OFFER_THEMES as readonly unknown[]).includes(value);
}

export function isOfferCtaType(value: unknown): value is OfferCtaType {
  return (OFFER_CTA_TYPES as readonly unknown[]).includes(value);
}

export function isOfferPlacement(value: unknown): value is OfferPlacement {
  return (OFFER_PLACEMENTS as readonly unknown[]).includes(value);
}

/**
 * The effective publishing status. Derived on every read so a scheduled offer
 * becomes live (and an ended one expires) without a background job.
 */
export function deriveOfferStatus(
  row: Pick<OfferRow, 'isActive' | 'startsAt' | 'endsAt'>,
  now: Date = new Date(),
): OfferStatus {
  if (!row.isActive) return 'draft';
  if (row.startsAt.getTime() > now.getTime()) return 'scheduled';
  if (row.endsAt && row.endsAt.getTime() <= now.getTime()) return 'expired';
  return 'live';
}

/** `endsAt` must be strictly after `startsAt` when both are set. */
export function assertOfferWindow(
  startsAt: Date,
  endsAt: Date | null | undefined,
): void {
  if (!endsAt) return;
  if (endsAt.getTime() <= startsAt.getTime()) {
    throw new ValidationError('Offer schedule is invalid', [
      { field: 'endsAt', message: 'Must be after the start time' },
    ]);
  }
}

export interface CtaInput {
  ctaType: OfferCtaType;
  ctaLabel?: string | null;
  serviceId?: string | null;
  ctaUrl?: string | null;
}

export interface NormalizedCta {
  ctaType: OfferCtaType;
  ctaLabel: string | null;
  serviceId: string | null;
  ctaUrl: string | null;
}

/**
 * Enforce the CTA's target and clear fields that do not belong to the chosen
 * type. Changing a service CTA to `wallet`, for example, must not leave a
 * stale `serviceId` behind.
 */
export function normalizeCtaFields(input: CtaInput): NormalizedCta {
  const ctaLabel = normalizeNullableText(input.ctaLabel);

  if (input.ctaType === 'service') {
    if (!input.serviceId) {
      throw new ValidationError('A service CTA needs a service', [
        { field: 'serviceId', message: 'Choose a service' },
      ]);
    }
    return {
      ctaType: 'service',
      ctaLabel,
      serviceId: input.serviceId,
      ctaUrl: null,
    };
  }

  if (input.ctaType === 'external') {
    if (!input.ctaUrl || !/^https:\/\//i.test(input.ctaUrl)) {
      throw new ValidationError('An external CTA needs a secure URL', [
        { field: 'ctaUrl', message: 'Use an https:// link' },
      ]);
    }
    return {
      ctaType: 'external',
      ctaLabel,
      serviceId: null,
      ctaUrl: input.ctaUrl,
    };
  }

  return {
    ctaType: input.ctaType,
    ctaLabel,
    serviceId: null,
    ctaUrl: null,
  };
}

export function clampOfferLimit(limit: number): number {
  if (!Number.isFinite(limit)) return OFFER_FEED_LIMIT_DEFAULT;
  return Math.min(Math.max(Math.trunc(limit), 1), OFFER_FEED_LIMIT_MAX);
}

export function normalizeNullableText(
  value: string | null | undefined,
): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** The customer-facing contract. Never leaks internal/analytics columns. */
export function toPublicOffer(
  row: OfferRow,
  ctx: PublicOfferContext,
): PublicOffer {
  const layout: OfferLayout = isOfferLayout(row.layout)
    ? row.layout
    : 'composed';
  const theme: OfferTheme = isOfferTheme(row.theme) ? row.theme : 'violet';
  const ctaType: OfferCtaType = isOfferCtaType(row.ctaType)
    ? row.ctaType
    : 'none';

  return {
    id: row.id,
    layout,
    title: row.title,
    subtitle: row.subtitle,
    badge: row.badge,
    code: row.code,
    theme,
    captionVisible: row.captionVisible,
    imageUrl: ctx.imageUrl,
    iconUrl: ctx.iconUrl,
    cta: publicCta(row, ctaType, ctx.ctaServiceActive),
    endsAt: row.endsAt ? row.endsAt.toISOString() : null,
  };
}

function publicCta(
  row: OfferRow,
  ctaType: OfferCtaType,
  serviceActive: boolean | null,
): PublicOfferCta {
  const label = row.ctaLabel ?? null;

  if (ctaType === 'service') {
    // A service can be deactivated after the offer was written. Keep the
    // offer visible, but drop the dead destination instead of navigating to it.
    if (!row.serviceId || serviceActive === false) {
      return { type: 'none', label: null, serviceId: null, url: null };
    }
    return {
      type: 'service',
      label,
      serviceId: row.serviceId,
      url: null,
    };
  }

  if (ctaType === 'external') {
    if (!row.ctaUrl) {
      return { type: 'none', label: null, serviceId: null, url: null };
    }
    return { type: 'external', label, serviceId: null, url: row.ctaUrl };
  }

  if (ctaType === 'wallet' || ctaType === 'bookings') {
    return { type: ctaType, label, serviceId: null, url: null };
  }

  return { type: 'none', label: null, serviceId: null, url: null };
}

/** The admin contract: the raw editor fields plus derived status and stats. */
export function toAdminOffer(
  row: OfferRow,
  ctx: AdminOfferContext,
): Record<string, unknown> {
  return {
    id: row.id,
    layout: row.layout,
    placement: row.placement,
    title: row.title,
    subtitle: row.subtitle,
    badge: row.badge,
    code: row.code,
    theme: row.theme,
    imageKey: row.imageKey,
    iconKey: row.iconKey,
    imageUrl: ctx.imageUrl,
    iconUrl: ctx.iconUrl,
    captionVisible: row.captionVisible,
    ctaType: row.ctaType,
    ctaLabel: row.ctaLabel,
    serviceId: row.serviceId,
    serviceName: ctx.serviceName,
    ctaServiceActive: ctx.ctaServiceActive,
    ctaUrl: row.ctaUrl,
    priority: row.priority,
    isActive: row.isActive,
    status: deriveOfferStatus(row),
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt ? row.endsAt.toISOString() : null,
    impressions: row.impressions,
    clicks: row.clicks,
    ctrPct:
      row.impressions > 0
        ? Math.round((row.clicks / row.impressions) * 1000) / 10
        : null,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
