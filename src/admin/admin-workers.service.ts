import 'reflect-metadata';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { DrizzleService } from '../db/drizzle.service';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import {
  kycDocuments,
  payoutBanks,
  workers,
  workerSkills,
  workerDues,
} from '../db/index';
import { NotFoundError, ValidationError } from '../common/errors';

type Db = NodePgDatabase<typeof schema>;

export const kycDecisionSchema = z.object({
  action: z.enum(['approve', 'reject']),
  reason: z.string().trim().max(500).optional(),
});

export const workerStatusSchema = z.object({
  status: z.enum(['active', 'suspended', 'blocked']),
});

/**
 * W06 — the admin KYC queue and worker directory (docs/05 §5).
 *
 * approve → every pending doc for the worker flips to approved and the
 * worker's `kyc_status` becomes approved (matchable — the candidate provider
 * already gates on it). reject → docs rejected + kyc_status rejected with the
 * reason, so the worker can fix and resubmit (new docs start pending again).
 */
@Injectable()
export class AdminWorkersService {
  constructor(private readonly drizzle: DrizzleService) {}

  private db(): Db {
    return this.drizzle.get();
  }

  /** The directory / KYC queue: workers with pending docs, or filtered. */
  async listWorkers(filters: { kyc?: string; status?: string }) {
    const conds = [];
    if (filters.kyc) conds.push(eq(workers.kycStatus, filters.kyc));
    if (filters.status) conds.push(eq(workers.status, filters.status));
    const where = conds.length ? and(...conds) : undefined;
    const rows = where
      ? await this.db()
          .select({
            id: workers.id,
            userId: workers.userId,
            fullName: workers.fullName,
            city: workers.city,
            kycStatus: workers.kycStatus,
            status: workers.status,
            ratingAvg: workers.ratingAvg,
            jobsCompleted: workers.jobsCompleted,
          })
          .from(workers)
          .where(where)
          .orderBy(asc(workers.createdAt))
      : await this.db()
          .select({
            id: workers.id,
            userId: workers.userId,
            fullName: workers.fullName,
            city: workers.city,
            kycStatus: workers.kycStatus,
            status: workers.status,
            ratingAvg: workers.ratingAvg,
            jobsCompleted: workers.jobsCompleted,
          })
          .from(workers)
          .orderBy(asc(workers.createdAt));
    return rows;
  }

  /** Full KYC dossier for one worker: profile, docs, skills, bank, dues. */
  async workerDetail(workerId: string) {
    const worker = await this.db()
      .select()
      .from(workers)
      .where(eq(workers.id, workerId))
      .limit(1)
      .then((rows) => rows[0]);
    if (!worker) throw new NotFoundError('Worker not found');
    const [docs, skills, bank, due] = await Promise.all([
      this.db()
        .select()
        .from(kycDocuments)
        .where(eq(kycDocuments.workerId, workerId))
        .orderBy(desc(kycDocuments.createdAt)),
      this.db()
        .select()
        .from(workerSkills)
        .where(eq(workerSkills.workerId, workerId))
        .orderBy(asc(workerSkills.createdAt)),
      this.db()
        .select()
        .from(payoutBanks)
        .where(eq(payoutBanks.workerId, workerId))
        .limit(1)
        .then((rows) => rows[0] ?? null),
      this.db()
        .select()
        .from(workerDues)
        .where(eq(workerDues.workerId, workerId))
        .limit(1)
        .then((rows) => rows[0] ?? null),
    ]);
    return {
      ...worker,
      documents: docs,
      skills,
      bank,
      duesPaisa: due?.duesPaisa ?? 0,
    };
  }

  /** Approve/reject a worker's KYC (their pending docs settle together). */
  async decideKyc(workerId: string, adminUserId: string, input: unknown) {
    const dto = parseOrThrow(kycDecisionSchema, input);
    const worker = await this.db()
      .select()
      .from(workers)
      .where(eq(workers.id, workerId))
      .limit(1)
      .then((rows) => rows[0]);
    if (!worker) throw new NotFoundError('Worker not found');

    return this.db()
      .transaction(async (tx) => {
        const targetDocs = await tx
          .select({ id: kycDocuments.id })
          .from(kycDocuments)
          .where(eq(kycDocuments.workerId, workerId));
        const next = dto.action === 'approve' ? 'approved' : 'rejected';
        if (targetDocs.length > 0) {
          await tx
            .update(kycDocuments)
            .set({
              status: next,
              reviewedBy: adminUserId,
              reviewedAt: new Date(),
            })
            .where(
              inArray(
                kycDocuments.id,
                targetDocs.map((d) => d.id),
              ),
            );
        }
        await tx
          .update(workers)
          .set({
            kycStatus: next,
            ...(dto.action === 'reject'
              ? { kycReason: dto.reason ?? null }
              : { kycReason: null }),
          })
          .where(eq(workers.id, workerId));
        return next;
      })
      .then((kycStatus) => ({ workerId, kycStatus }));
  }

  /** Admin can suspend/block a worker (blocks new matches via status gate). */
  async setWorkerStatus(workerId: string, input: unknown) {
    const dto = parseOrThrow(workerStatusSchema, input);
    const rows = await this.db()
      .update(workers)
      .set({ status: dto.status })
      .where(eq(workers.id, workerId))
      .returning({ id: workers.id, status: workers.status });
    if (rows.length === 0) throw new NotFoundError('Worker not found');
    return rows[0];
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
