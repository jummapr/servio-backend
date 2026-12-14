import 'reflect-metadata';
import { Injectable } from '@nestjs/common';
import { and, desc, eq, not } from 'drizzle-orm';
import { z } from 'zod';
import { DrizzleService } from '../db/drizzle.service';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import { addresses } from '../db/index';
import {
  NotFoundError,
  UnprocessableError,
  ValidationError,
} from '../common/errors';
import { GeocodeService } from './geocode.service';

type Db = NodePgDatabase<typeof schema>;

/** Pincode — India-first MVP (docs/00 §7). */
const PINCODE_RE = /^\d{6}$/;

const addressShape = {
  label: z.enum(['home', 'office', 'other']).default('home'),
  line1: z.string().trim().min(1, 'line1 is required').max(200),
  line2: z.string().trim().max(200).optional().nullable(),
  landmark: z.string().trim().max(200).optional().nullable(),
  city: z.string().trim().min(1, 'city is required').max(80),
  pincode: z
    .string()
    .trim()
    .regex(PINCODE_RE, 'pincode must be exactly 6 digits'),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  isDefault: z.boolean().optional(),
};

export const createAddressSchema = z.object(addressShape);
export const updateAddressSchema = z.object(addressShape).partial();

export type CreateAddressInput = z.infer<typeof createAddressSchema>;
export type UpdateAddressInput = z.infer<typeof updateAddressSchema>;

/**
 * OpenAPI schemas used by the Swagger docs (`@ApiBody`/`@ApiResponse` on the
 * addresses controller). The runtime validation shape lives in the Zod
 * schemas above — this mirror exists for documentation only.
 */
export const AddressInputSchemaDoc = {
  type: 'object',
  properties: {
    label: {
      type: 'string',
      enum: ['home', 'office', 'other'],
      default: 'home',
    },
    line1: {
      type: 'string',
      minLength: 1,
      maxLength: 200,
      description: 'First address line (required)',
    },
    line2: { type: 'string', maxLength: 200, nullable: true },
    landmark: { type: 'string', maxLength: 200, nullable: true },
    city: {
      type: 'string',
      minLength: 1,
      maxLength: 80,
      description: 'Required',
    },
    pincode: {
      type: 'string',
      pattern: '^\\d{6}$',
      description: 'Exactly 6 digits (India)',
    },
    lat: {
      type: 'number',
      minimum: -90,
      maximum: 90,
      description: 'Must be provided as a pair with lng',
    },
    lng: {
      type: 'number',
      minimum: -180,
      maximum: 180,
      description: 'Must be provided as a pair with lat',
    },
    isDefault: { type: 'boolean', description: 'At most one default per user' },
  },
  required: ['line1', 'city', 'pincode'],
  example: {
    label: 'home',
    line1: '12, MG Road',
    landmark: 'Near post office',
    city: 'Bengaluru',
    pincode: '560001',
    lat: 12.9716,
    lng: 77.5946,
    isDefault: true,
  },
};

export const AddressSchemaDoc = {
  type: 'object',
  properties: {
    id: { type: 'string', format: 'uuid' },
    userId: { type: 'string', description: 'Better Auth user id (text FK)' },
    label: { type: 'string', enum: ['home', 'office', 'other'] },
    line1: { type: 'string' },
    line2: { type: 'string', nullable: true },
    landmark: { type: 'string', nullable: true },
    city: { type: 'string' },
    pincode: { type: 'string' },
    lat: { type: 'number' },
    lng: { type: 'number' },
    isDefault: { type: 'boolean' },
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
  },
};

/**
 * U06 — the customer/worker address book.
 *
 * Coordinates come from the client (map pin) or Google geocoding when the
 * client only sends text. Only the owner may read/modify their own rows.
 * `is_default` is enforced as "at most one per user" inside a transaction.
 *
 * All inputs are Zod-validated here — throws `ValidationError` (400) with
 * per-field details, or `UnprocessableError` (422) when coordinates are
 * mandatory but unobtainable.
 */
@Injectable()
export class AddressesService {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly geocode: GeocodeService,
  ) {}

  private db(): Db {
    return this.drizzle.get();
  }

  async create(userId: string, input: CreateAddressInput) {
    const dto = parseOrThrow(createAddressSchema, input);
    const coords = await this.resolveCoordinates(dto, null);

    return this.db().transaction(async (tx) => {
      if (dto.isDefault) {
        await tx
          .update(addresses)
          .set({ isDefault: false })
          .where(eq(addresses.userId, userId));
      }
      const rows = await tx
        .insert(addresses)
        .values({
          userId,
          label: dto.label,
          line1: dto.line1,
          line2: dto.line2 ?? null,
          landmark: dto.landmark ?? null,
          city: dto.city,
          pincode: dto.pincode,
          lat: coords.lat,
          lng: coords.lng,
          isDefault: dto.isDefault ?? false,
        })
        .returning();
      return rows[0]!;
    });
  }

  async list(userId: string) {
    return this.db()
      .select()
      .from(addresses)
      .where(eq(addresses.userId, userId))
      .orderBy(desc(addresses.isDefault), desc(addresses.createdAt));
  }

  async get(userId: string, id: string) {
    const row = await this.db()
      .select()
      .from(addresses)
      .where(and(eq(addresses.userId, userId), eq(addresses.id, id)))
      .limit(1)
      .then((rows) => rows[0]);
    if (!row) throw new NotFoundError('Address not found');
    return row;
  }

  async update(userId: string, id: string, input: UpdateAddressInput) {
    const dto = parseOrThrow(updateAddressSchema, input);
    const existing = await this.get(userId, id);

    const coords = await this.resolveCoordinates(dto, existing);

    return this.db().transaction(async (tx) => {
      if (dto.isDefault) {
        await tx
          .update(addresses)
          .set({ isDefault: false })
          .where(and(eq(addresses.userId, userId), not(eq(addresses.id, id))));
      }
      const rows = await tx
        .update(addresses)
        .set({
          ...(dto.label !== undefined ? { label: dto.label } : {}),
          ...(dto.line1 !== undefined ? { line1: dto.line1 } : {}),
          ...(dto.line2 !== undefined ? { line2: dto.line2 } : {}),
          ...(dto.landmark !== undefined ? { landmark: dto.landmark } : {}),
          ...(dto.city !== undefined ? { city: dto.city } : {}),
          ...(dto.pincode !== undefined ? { pincode: dto.pincode } : {}),
          lat: coords.lat,
          lng: coords.lng,
          ...(dto.isDefault !== undefined ? { isDefault: dto.isDefault } : {}),
        })
        .where(and(eq(addresses.userId, userId), eq(addresses.id, id)))
        .returning();
      return rows[0]!;
    });
  }

  async remove(userId: string, id: string): Promise<void> {
    const rows = await this.db()
      .delete(addresses)
      .where(and(eq(addresses.userId, userId), eq(addresses.id, id)))
      .returning({ id: addresses.id });
    if (rows.length === 0) throw new NotFoundError('Address not found');
  }

  /**
   * Decides coordinates for a create/update:
   * - client sent lat+lng → trust them (validated ranges)
   * - only one of lat/lng → 422 (they must come as a pair)
   * - neither, and the address text did not change → keep existing coords
   *   (e.g. updating only the label)
   * - neither, and text changed/created → geocode; null result (no API key
   *   or failure) → 422
   */
  private async resolveCoordinates(
    dto: {
      lat?: number;
      lng?: number;
      line1?: string | null;
      city?: string;
      pincode?: string;
    },
    existing: {
      lat: number;
      lng: number;
      line1: string;
      city: string;
      pincode: string;
    } | null,
  ): Promise<{ lat: number; lng: number }> {
    const hasLat = dto.lat !== undefined;
    const hasLng = dto.lng !== undefined;
    if (hasLat !== hasLng) {
      throw new UnprocessableError('lat and lng must be provided together');
    }
    if (hasLat && hasLng) return { lat: dto.lat!, lng: dto.lng! };

    if (existing) {
      const textChanged =
        (dto.line1 !== undefined && dto.line1 !== existing.line1) ||
        (dto.city !== undefined && dto.city !== existing.city) ||
        (dto.pincode !== undefined && dto.pincode !== existing.pincode);
      if (!textChanged) return { lat: existing.lat, lng: existing.lng };
    }

    const line1 = dto.line1 ?? existing?.line1 ?? '';
    const city = dto.city ?? existing?.city ?? '';
    const pincode = dto.pincode ?? existing?.pincode ?? '';
    const coords = await this.geocode.geocode(
      [line1, city, pincode].filter(Boolean).join(', '),
    );
    if (!coords) {
      throw new UnprocessableError(
        'No coordinates supplied and the address could not be geocoded — send lat/lng (map pin) or configure GOOGLE_MAPS_API_KEY',
      );
    }
    return coords;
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
