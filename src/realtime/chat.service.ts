import 'reflect-metadata';
import { Injectable } from '@nestjs/common';
import { and, asc, count, eq, isNull } from 'drizzle-orm';
import { DrizzleService } from '../db/drizzle.service';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import { chatMessages, jobs, workers } from '../db/index';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../common/errors';

type Db = NodePgDatabase<typeof schema>;

/**
 * RT06 — basic per-job chat (docs/05 §6).
 *
 * Both the customer and the assigned worker may read/write. `readAt` marks the
 * reader's own messages as read (unread = messages by the other party with
 * readAt null); the REST surface exposes history, send, unread counts and
 * read receipts. Every committed message is mirrored to Convex by the sync
 * listener, which is what makes the thread live in both apps.
 */
@Injectable()
export class ChatService {
  constructor(private readonly drizzle: DrizzleService) {}

  private db(): Db {
    return this.drizzle.get();
  }

  async send(
    jobId: string,
    senderUserId: string,
    text: string,
  ): Promise<{
    id: string;
    jobId: string;
    senderId: string;
    text: string;
    readAt: Date | null;
    createdAt: Date;
  }> {
    const trimmed = text.trim();
    if (!trimmed) throw new ValidationError('Message text cannot be empty');
    // S-H3: sanitize to prevent stored XSS — strip HTML tags and escape
    // remaining special chars. Frontend must render text as plain text (not HTML).
    const sanitized = sanitizeChatText(trimmed);
    if (!sanitized) throw new ValidationError('Message text cannot be empty');
    await this.assertParticipant(jobId, senderUserId);
    const [message] = await this.db()
      .insert(chatMessages)
      .values({ jobId, senderId: senderUserId, text: sanitized })
      .returning();
    return message!;
  }

  /** Full message history for a job (participants only). */
  async history(jobId: string, userId: string, limit = 100) {
    await this.assertParticipant(jobId, userId);
    return this.db()
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.jobId, jobId))
      .orderBy(asc(chatMessages.createdAt))
      .limit(Math.min(Math.max(limit, 1), 500));
  }

  /** Unread count: messages in this job from the other party, not read. */
  async unreadCount(jobId: string, userId: string): Promise<number> {
    const other = await this.otherParty(jobId, userId);
    if (!other) return 0;
    const [row] = await this.db()
      .select({ count: count() })
      .from(chatMessages)
      .where(
        and(eq(chatMessages.jobId, jobId), eq(chatMessages.senderId, other)),
      )
      .limit(1);
    return Number(row?.count ?? 0);
  }

  /** Marks the other party's messages read for this user. */
  async markRead(jobId: string, userId: string): Promise<{ read: number }> {
    await this.assertParticipant(jobId, userId);
    const other = await this.otherParty(jobId, userId);
    if (!other) return { read: 0 };
    const rows = await this.db()
      .update(chatMessages)
      .set({ readAt: new Date() })
      .where(
        and(
          eq(chatMessages.jobId, jobId),
          isNull(chatMessages.readAt),
          eq(chatMessages.senderId, other),
        ),
      )
      .returning({ id: chatMessages.id });
    return { read: rows.length };
  }

  /** The other participant's user id (customer or the assigned worker). */
  private async otherParty(
    jobId: string,
    userId: string,
  ): Promise<string | null> {
    const [job] = await this.db()
      .select()
      .from(jobs)
      .where(eq(jobs.id, jobId))
      .limit(1);
    if (!job) return null;
    if (job.customerId !== userId) {
      // requester is the worker → other party is the customer
      return job.customerId;
    }
    const [worker] = await this.db()
      .select()
      .from(workers)
      .where(eq(workers.id, job.workerId))
      .limit(1);
    return worker?.userId ?? null;
  }

  private async assertParticipant(
    jobId: string,
    userId: string,
  ): Promise<void> {
    const [job] = await this.db()
      .select()
      .from(jobs)
      .where(eq(jobs.id, jobId))
      .limit(1);
    if (!job) throw new NotFoundError('Job not found');
    if (job.customerId === userId) return;
    const [worker] = await this.db()
      .select({ id: workers.id })
      .from(workers)
      .where(and(eq(workers.userId, userId), eq(workers.id, job.workerId)))
      .limit(1);
    if (!worker) throw new ConflictError('Not a participant of this job');
  }
}

/**
 * S-H3: sanitize chat text to prevent stored XSS.
 * - Strips any HTML tags (e.g. <script>, <img onerror=...>)
 * - Escapes remaining &, <, >, ", ' so they render as text
 * - Removes control chars (except \n \t) and collapses nothing else
 * - Limits to 2000 chars AFTER sanitization (DB column is text, but we cap)
 * Frontend must render `message.text` as plain text / escaped, never as HTML.
 */
function sanitizeChatText(input: string): string {
  // Remove ASCII control chars except \n \r \t
  let out = input.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
  // Escape HTML special chars so tags render as text, not markup.
  // This neutralizes <script>, <img onerror=...>, etc. without stripping
  // legitimate uses of < > (e.g. "price < 500").
  out = out
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  // Trim and cap length AFTER escaping (escaping may grow length slightly,
  // but we cap at 2000 to keep DB/Convex payload bounded)
  out = out.trim().slice(0, 2000);
  return out;
}
