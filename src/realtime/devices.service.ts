import 'reflect-metadata';
import { Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { DrizzleService } from '../db/drizzle.service';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import { devices } from '../db/index';
import { ValidationError } from '../common/errors';

type Db = NodePgDatabase<typeof schema>;

export const registerDeviceSchema = z.object({
  platform: z.enum(['android', 'ios']),
  fcmToken: z.string().trim().min(10).max(500),
  appVersion: z.string().trim().max(20).optional(),
});

export const unregisterDeviceSchema = z.object({
  fcmToken: z.string().trim().min(10).max(500),
});

/**
 * RT03 — device registry (docs/04 §3). Upserts by (user_id, fcm_token) so
 * re-installs and token rotation never duplicate. PushService reads this to
 * fan out FCM messages.
 */
@Injectable()
export class DevicesService {
  constructor(private readonly drizzle: DrizzleService) {}

  private db(): Db {
    return this.drizzle.get();
  }

  async register(userId: string, input: unknown) {
    const parsed = registerDeviceSchema.safeParse(input);
    if (!parsed.success) {
      throw new ValidationError(
        'Invalid input data',
        parsed.error.issues.map((issue) => ({
          field: issue.path.join('.') || '(body)',
          message: issue.message,
        })),
      );
    }
    const dto = parsed.data;
    const rows = await this.db()
      .insert(devices)
      .values({
        userId,
        platform: dto.platform,
        fcmToken: dto.fcmToken,
        appVersion: dto.appVersion ?? null,
        lastSeenAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [devices.userId, devices.fcmToken],
        set: {
          platform: dto.platform,
          appVersion: dto.appVersion ?? null,
          lastSeenAt: new Date(),
          updatedAt: new Date(),
        },
      })
      .returning();
    return rows[0]!;
  }

  /**
   * Detach one of this user's devices (sign-out).
   *
   * Scoped to `userId` on purpose: a token is only ever deletable by the
   * account that registered it, so a leaked token cannot be used to unsubscribe
   * somebody else. Without this, signing out on a shared phone would leave the
   * device registered to the previous worker and every later push for the old
   * account would surface on the new worker's phone.
   */
  async unregister(
    userId: string,
    input: unknown,
  ): Promise<{ removed: number }> {
    const parsed = unregisterDeviceSchema.safeParse(input);
    if (!parsed.success) {
      throw new ValidationError(
        'Invalid input data',
        parsed.error.issues.map((issue) => ({
          field: issue.path.join('.') || '(body)',
          message: issue.message,
        })),
      );
    }
    const rows = await this.db()
      .delete(devices)
      .where(
        and(
          eq(devices.userId, userId),
          eq(devices.fcmToken, parsed.data.fcmToken),
        ),
      )
      .returning({ id: devices.id });
    return { removed: rows.length };
  }

  async tokensFor(
    userIds: string[],
  ): Promise<Array<{ userId: string; fcmToken: string; platform: string }>> {
    if (userIds.length === 0) return [];
    return this.db()
      .select({
        userId: devices.userId,
        fcmToken: devices.fcmToken,
        platform: devices.platform,
      })
      .from(devices)
      .where(inArray(devices.userId, userIds));
  }

  /**
   * Drop tokens a provider has permanently rejected (APNs 410 Gone / FCM
   * `registration-token-not-registered`).
   *
   * Without this the table only ever grows: a reinstall or a logout leaves an
   * unreachable token behind, and every notification pays to send to it and
   * fails. Only hard, permanent failures are removed — transient errors like
   * APNs 429/5xx deliberately keep the token so a later send can succeed.
   */
  async removeTokens(tokens: string[]): Promise<number> {
    if (tokens.length === 0) return 0;
    const rows = await this.db()
      .delete(devices)
      .where(inArray(devices.fcmToken, tokens))
      .returning({ id: devices.id });
    return rows.length;
  }
}
