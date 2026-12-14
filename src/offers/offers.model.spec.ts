import 'reflect-metadata';
import { describe, expect, it } from '@jest/globals';
import { ValidationError } from '../common/errors';
import {
  clampOfferLimit,
  deriveOfferStatus,
  normalizeCtaFields,
  toPublicOffer,
  type OfferRow,
} from './offers.model';
import { createOfferSchema } from './offers.service';

const NOW = new Date('2026-11-03T10:00:00.000Z');

function row(overrides: Partial<OfferRow> = {}): OfferRow {
  return {
    id: '11111111-1111-1111-1111-111111111111',
    layout: 'composed',
    placement: 'home',
    title: '₹50 off',
    subtitle: 'This week only',
    badge: 'WELCOME',
    code: 'WELCOME50',
    theme: 'violet',
    imageKey: null,
    iconKey: null,
    captionVisible: true,
    ctaType: 'none',
    ctaLabel: null,
    serviceId: null,
    ctaUrl: null,
    priority: 0,
    isActive: true,
    startsAt: new Date('2026-11-01T00:00:00.000Z'),
    endsAt: null,
    impressions: 0,
    clicks: 0,
    createdBy: null,
    createdAt: new Date('2026-11-01T00:00:00.000Z'),
    updatedAt: new Date('2026-11-01T00:00:00.000Z'),
    ...overrides,
  };
}

describe('deriveOfferStatus', () => {
  it('is a draft when the publish switch is off', () => {
    expect(deriveOfferStatus(row({ isActive: false }), NOW)).toBe('draft');
  });

  it('is scheduled before the start', () => {
    expect(
      deriveOfferStatus(
        row({ startsAt: new Date('2026-11-04T00:00:00.000Z') }),
        NOW,
      ),
    ).toBe('scheduled');
  });

  it('is live inside the window', () => {
    expect(
      deriveOfferStatus(
        row({ endsAt: new Date('2026-11-10T00:00:00.000Z') }),
        NOW,
      ),
    ).toBe('live');
  });

  it('is expired once the end passes', () => {
    expect(
      deriveOfferStatus(
        row({ endsAt: new Date('2026-11-02T00:00:00.000Z') }),
        NOW,
      ),
    ).toBe('expired');
  });
});

describe('normalizeCtaFields', () => {
  it('requires a service id for a service CTA', () => {
    expect(() =>
      normalizeCtaFields({ ctaType: 'service', serviceId: null }),
    ).toThrow(ValidationError);
  });

  it('requires an https URL for an external CTA', () => {
    expect(() =>
      normalizeCtaFields({
        ctaType: 'external',
        ctaUrl: 'http://insecure.example',
      }),
    ).toThrow(ValidationError);
  });

  it('clears stale targets when the type changes', () => {
    expect(
      normalizeCtaFields({
        ctaType: 'wallet',
        serviceId: '22222222-2222-2222-2222-222222222222',
        ctaUrl: 'https://example.com',
      }),
    ).toEqual({
      ctaType: 'wallet',
      ctaLabel: null,
      serviceId: null,
      ctaUrl: null,
    });
  });

  it('keeps the target for the chosen type', () => {
    expect(
      normalizeCtaFields({
        ctaType: 'service',
        serviceId: '22222222-2222-2222-2222-222222222222',
        ctaLabel: '  Book now  ',
        ctaUrl: 'https://example.com',
      }),
    ).toEqual({
      ctaType: 'service',
      ctaLabel: 'Book now',
      serviceId: '22222222-2222-2222-2222-222222222222',
      ctaUrl: null,
    });
  });
});

describe('toPublicOffer', () => {
  it('never leaks analytics or editor-only fields', () => {
    const offer = toPublicOffer(row(), {
      imageUrl: null,
      iconUrl: null,
      ctaServiceActive: null,
    });
    expect(offer).not.toHaveProperty('impressions');
    expect(offer).not.toHaveProperty('clicks');
    expect(offer).not.toHaveProperty('isActive');
    expect(offer).not.toHaveProperty('createdBy');
  });

  it('downgrades a service CTA when the service is inactive', () => {
    const offer = toPublicOffer(
      row({
        ctaType: 'service',
        serviceId: '22222222-2222-2222-2222-222222222222',
        ctaLabel: 'Book now',
      }),
      { imageUrl: null, iconUrl: null, ctaServiceActive: false },
    );
    expect(offer.cta).toEqual({
      type: 'none',
      label: null,
      serviceId: null,
      url: null,
    });
  });

  it('keeps the service CTA when the service is active', () => {
    const offer = toPublicOffer(
      row({
        ctaType: 'service',
        serviceId: '22222222-2222-2222-2222-222222222222',
        ctaLabel: 'Book now',
      }),
      { imageUrl: null, iconUrl: null, ctaServiceActive: true },
    );
    expect(offer.cta.type).toBe('service');
    expect(offer.cta.serviceId).toBe('22222222-2222-2222-2222-222222222222');
  });

  it('returns the server-built image URL', () => {
    const offer = toPublicOffer(row({ imageKey: 'offer-banners/a/b.jpg' }), {
      imageUrl: 'https://ik.example/tr:w-1200,h-600/a.jpg',
      iconUrl: null,
      ctaServiceActive: null,
    });
    expect(offer.imageUrl).toBe('https://ik.example/tr:w-1200,h-600/a.jpg');
    expect(offer.iconUrl).toBeNull();
  });
});

describe('createOfferSchema', () => {
  it('keeps an explicit null end date as null, not the Unix epoch', () => {
    const parsed = createOfferSchema.parse({
      title: 'Weekend offer',
      endsAt: null,
    });
    expect(parsed.endsAt).toBeNull();
  });

  it('accepts an empty code so a client can clear it', () => {
    const parsed = createOfferSchema.parse({
      title: 'Weekend offer',
      code: '',
    });
    expect(parsed.code).toBe('');
  });
});

describe('clampOfferLimit', () => {
  it('defaults to 5 for a non-finite value', () => {
    expect(clampOfferLimit(Number.NaN)).toBe(5);
  });

  it('clamps to 1–10', () => {
    expect(clampOfferLimit(0)).toBe(1);
    expect(clampOfferLimit(99)).toBe(10);
  });
});
