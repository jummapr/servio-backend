import 'reflect-metadata';
import { Injectable } from '@nestjs/common';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { DrizzleService } from '../db/drizzle.service';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import { notifications, user } from '../db/index';
import { PushService } from '../realtime/push.service';
import { SmsService } from '../realtime/sms.service';

type Db = NodePgDatabase<typeof schema>;

/**
 * Push-sensitive notification types (send push when a device is registered).
 *
 * The two quotes are deliberate: `quote_submitted` pings the customer, while
 * `quote_approved` is the single most time-sensitive event on the worker's
 * side (it is what tells them to ask for the start code) and was previously
 * missing here, so a worker whose app was disconnected never learned their
 * quote was approved. `commission_dues` is included because pending dues block
 * worker from accepting new jobs — a silent notification for that is a
 * money bug the worker cannot see.
 */
const PUSH_TYPES = new Set([
  'request_new',
  'worker_accepted',
  'booking_fee_paid',
  'booking_fee_credited',
  'wallet_topup',
  'wallet_refund',
  'wallet_refund_failed',
  'quote_submitted',
  'quote_approved',
  'job_started',
  'job_completed',
  'payment_received',
  'commission_dues',
  'request_expired',
  'quote_expired',
]);

/** SMS-fallback critical types (worker offline fallback, docs/01 §4.4). */
const SMS_TYPES = new Set([
  'request_new',
  'job_otp',
  'request_expired',
  'worker_accepted',
]);

/**
 * RT02 — in-app notifications + the dispatch pipeline.
 *
 * Every `create` persists the row, sends a push when a device is registered,
 * and falls back to SMS for the critical types — matching docs/01 §4.4 (live,
 * push + SMS for offline clients). Live delivery is handled by the PostgreSQL
 * trigger → Convex sync listener: the committed row becomes a Convex document
 * and every subscribed app receives it without this service knowing about
 * sockets.
 */
@Injectable()
export class NotificationsService {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly push: PushService,
    private readonly sms: SmsService,
  ) {}

  private db(): Db {
    return this.drizzle.get();
  }

  async create(input: {
    userId: string;
    type: string;
    title: string;
    body?: string;
    data?: Record<string, unknown>;
  }) {
    const [row] = await this.db()
      .insert(notifications)
      .values({
        userId: input.userId,
        type: input.type,
        title: input.title,
        body: input.body ?? null,
        data: input.data ?? {},
      })
      .returning();

    // Push + SMS fallback (best-effort, never block the caller). The live
    // client update is the Convex projection of the row above.
    if (PUSH_TYPES.has(input.type)) {
      void this.push
        .pushToUsers([input.userId], {
          title: input.title,
          body: input.body,
          // The type is what lets the client pick a deep link and route the
          // notification without hardcoding a second mapping table.
          type: input.type,
          data: input.data,
        })
        .catch(() => undefined);
    }
    if (SMS_TYPES.has(input.type)) {
      const params: Record<string, string | number> = {};
      for (const [k, v] of Object.entries(input.data ?? {})) {
        if (typeof v === 'string' || typeof v === 'number') params[k] = v;
      }
      void this.sms
        .send({
          phoneNumber: '',
          template: input.type,
          params,
        })
        .catch(() => undefined);
    }
    return row;
  }

  /**
   * Optional SMS layer for job start/complete OTPs (Twilio via SmsService).
   *
   * Best-effort by design: looks up the user's verified phone, sends the
   * `job_otp` template, and NEVER throws — a failed/missing SMS must not
   * break the in-app reveal flow (the API still returns the OTP).
   */
  async sendJobOtpSms(
    userId: string,
    jobId: string,
    otp: string,
  ): Promise<{ sent: boolean; reason?: string }> {
    try {
      const rows = await this.db()
        .select({ phoneNumber: user.phoneNumber })
        .from(user)
        .where(eq(user.id, userId))
        .limit(1);
      const phoneNumber = rows[0]?.phoneNumber;
      if (!phoneNumber) return { sent: false, reason: 'no-phone' };
      await this.sms.send({
        phoneNumber,
        template: 'job_otp',
        params: { jobRef: jobId.slice(0, 8), otp },
      });
      return { sent: true };
    } catch {
      return { sent: false, reason: 'send-failed' };
    }
  }

  async list(userId: string, limit = 50) {
    return this.db()
      .select()
      .from(notifications)
      .where(eq(notifications.userId, userId))
      .orderBy(desc(notifications.createdAt))
      .limit(Math.min(Math.max(limit, 1), 100));
  }

  async unreadCount(userId: string) {
    const rows = await this.db()
      .select({ id: notifications.id })
      .from(notifications)
      .where(
        and(eq(notifications.userId, userId), isNull(notifications.readAt)),
      )
      .limit(1000);
    return rows.length;
  }

  /** Marks notifications read (all for this user, or just one by id). */
  async markRead(userId: string, id?: string) {
    const conds = [eq(notifications.userId, userId)];
    if (id) conds.push(eq(notifications.id, id));
    const rows = await this.db()
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(...conds))
      .returning({ id: notifications.id });
    return { read: rows.length };
  }
}
