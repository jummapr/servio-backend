import 'reflect-metadata';
import { Injectable } from '@nestjs/common';
import { and, asc, count, eq, not, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { DrizzleService } from '../db/drizzle.service';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import { services, serviceQuestions } from '../db/index';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../common/errors';
import { searchTokens, tokenRegex } from '../common/search-text';
import { parseOrThrow } from '../common/validation';
import { CATALOG_SEED } from './catalog.seed';

type Db = NodePgDatabase<typeof schema>;

export const createServiceSchema = z.object({
  name: z.string().trim().min(1).max(80),
  slug: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9-]+$/, 'slug must be lowercase kebab-case'),
  description: z.string().trim().max(2000).optional().nullable(),
  iconUrl: z.string().trim().max(500).optional().nullable(),
  category: z.string().trim().max(40).default('home-services'),
  commissionPct: z.number().min(0).max(100).optional(),
  isActive: z.boolean().optional(),
});

export const updateServiceSchema = createServiceSchema.partial();

export const createQuestionSchema = z.object({
  question: z.string().trim().min(1).max(500),
  inputType: z.enum(['text', 'select', 'number', 'photo']).default('text'),
  options: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  required: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(999).optional(),
});

export const updateQuestionSchema = createQuestionSchema.partial();

export type CreateServiceInput = z.infer<typeof createServiceSchema>;
export type CreateQuestionInput = z.infer<typeof createQuestionSchema>;

/**
 * R01/R02 — service catalog + wizard questions.
 *
 * Public reads only expose `is_active` services; admin CRUD (Phase 7 A05 will
 * grow from here) manages everything. Seeding (R01: 10 categories) runs from
 * the sweeper at boot and can be re-run idempotently via the admin endpoint —
 * upsert by slug so it never duplicates.
 */
@Injectable()
export class CatalogService {
  constructor(private readonly drizzle: DrizzleService) {}

  private db(): Db {
    return this.drizzle.get();
  }

  // --- Public catalog ---

  async listActive() {
    return this.db()
      .select()
      .from(services)
      .where(eq(services.isActive, true))
      .orderBy(asc(services.name));
  }

  /** Public catalog text search — name, slug or description token prefix. */
  async searchActive(query: string, limit = 20) {
    const tokens = searchTokens(query);
    if (tokens.length === 0) return [];

    const tokenConditions = tokens.map((token) => {
      const pattern = tokenRegex(token);
      return or(
        sql`${services.name} ~* ${pattern}`,
        sql`${services.slug} ~* ${pattern}`,
        sql`coalesce(${services.description}, '') ~* ${pattern}`,
      ) as SQL;
    });

    // A name match is a stronger signal than a description match, so the
    // first token decides relevance before the alphabetical fallback.
    const relevance = sql`case
      when ${services.name} ~* ${tokenRegex(tokens[0]!)} then 0
      when ${services.slug} ~* ${tokenRegex(tokens[0]!)} then 1
      else 2
    end`;

    return this.db()
      .select()
      .from(services)
      .where(and(eq(services.isActive, true), ...tokenConditions))
      .orderBy(relevance, asc(services.name))
      .limit(Math.min(Math.max(limit, 1), 50));
  }

  async getActive(id: string) {
    const row = await this.db()
      .select()
      .from(services)
      .where(and(eq(services.id, id), eq(services.isActive, true)))
      .limit(1)
      .then((rows) => rows[0]);
    if (!row) throw new NotFoundError('Service not found');
    return row;
  }

  /** Service + its wizard questions — the form render contract (R02). */
  async getDetail(id: string) {
    const service = await this.getActive(id);
    const questions = await this.db()
      .select()
      .from(serviceQuestions)
      .where(eq(serviceQuestions.serviceId, id))
      .orderBy(
        asc(serviceQuestions.sortOrder),
        asc(serviceQuestions.createdAt),
      );
    return { ...service, questions };
  }

  // --- Admin CRUD ---

  async adminList(includeInactive = true) {
    if (includeInactive)
      return this.db().select().from(services).orderBy(asc(services.name));
    return this.listActive();
  }

  async adminCreate(input: CreateServiceInput) {
    const dto = parseOrThrow(createServiceSchema, input);
    const existing = await this.db()
      .select({ id: services.id })
      .from(services)
      .where(eq(services.slug, dto.slug))
      .limit(1)
      .then((rows) => rows[0]);
    if (existing) throw new ConflictError(`slug already in use: ${dto.slug}`);
    const rows = await this.db()
      .insert(services)
      .values({
        name: dto.name,
        slug: dto.slug,
        description: dto.description ?? null,
        iconUrl: dto.iconUrl ?? null,
        category: dto.category,
        commissionPct: dto.commissionPct ?? 10,
        isActive: dto.isActive ?? true,
      })
      .returning();
    return rows[0]!;
  }

  async adminUpdate(id: string, input: unknown) {
    await this.adminGet(id);
    const dto = parseOrThrow(updateServiceSchema, input);
    if (Object.keys(dto).length === 0) {
      throw new ValidationError('Nothing to update');
    }
    if (dto.slug !== undefined) {
      const clash = await this.db()
        .select({ id: services.id })
        .from(services)
        .where(and(eq(services.slug, dto.slug), not(eq(services.id, id))))
        .limit(1)
        .then((rows) => rows[0]);
      if (clash) throw new ConflictError(`slug already in use: ${dto.slug}`);
    }
    const rows = await this.db()
      .update(services)
      .set({
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.slug !== undefined ? { slug: dto.slug } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description }
          : {}),
        ...(dto.iconUrl !== undefined ? { iconUrl: dto.iconUrl } : {}),
        ...(dto.category !== undefined ? { category: dto.category } : {}),
        ...(dto.commissionPct !== undefined
          ? { commissionPct: dto.commissionPct }
          : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      })
      .where(eq(services.id, id))
      .returning();
    return rows[0]!;
  }

  private async adminGet(id: string) {
    const row = await this.db()
      .select()
      .from(services)
      .where(eq(services.id, id))
      .limit(1)
      .then((rows) => rows[0]);
    if (!row) throw new NotFoundError('Service not found');
    return row;
  }

  // --- Seeding (R01) ---

  /** Inserts the 10 categories when the catalog is empty (boot-time, idempotent). */
  async seedIfEmpty(): Promise<'seeded' | 'already-populated'> {
    const rows = await this.db().select({ count: count() }).from(services);
    const total = Number(rows[0]?.count ?? 0);
    if (total > 0) return 'already-populated';
    await this.seed();
    return 'seeded';
  }

  /** Upserts the seed catalog by slug — re-runnable without duplicates. */
  async seed(): Promise<number> {
    const rows = await this.db()
      .insert(services)
      .values(CATALOG_SEED.map((item) => ({ ...item, iconUrl: null })))
      .onConflictDoUpdate({
        target: services.slug,
        set: {
          name: sql.raw('excluded.name'),
          description: sql.raw('excluded.description'),
          commissionPct: sql.raw('excluded.commission_pct'),
          isActive: sql.raw('excluded.is_active'),
        },
      })
      .returning({ id: services.id });
    return rows.length;
  }
}

/**
 * R02 — wizard questions, scoped to their service (admin-managed).
 * The public render contract is `CatalogService.getDetail` (questions array).
 */
@Injectable()
export class ServiceQuestionsService {
  constructor(private readonly drizzle: DrizzleService) {}

  private db(): Db {
    return this.drizzle.get();
  }

  async list(serviceId: string) {
    return this.db()
      .select()
      .from(serviceQuestions)
      .where(eq(serviceQuestions.serviceId, serviceId))
      .orderBy(
        asc(serviceQuestions.sortOrder),
        asc(serviceQuestions.createdAt),
      );
  }

  async create(serviceId: string, input: unknown) {
    const dto = parseOrThrow(createQuestionSchema, input);
    if (
      dto.inputType === 'select' &&
      (!dto.options || dto.options.length === 0)
    ) {
      throw new ValidationError(
        'select questions require at least one option',
        [{ field: 'options', message: 'required for inputType=select' }],
      );
    }
    const rows = await this.db()
      .insert(serviceQuestions)
      .values({
        serviceId,
        question: dto.question,
        inputType: dto.inputType,
        options: dto.options ?? [],
        required: dto.required ?? false,
        sortOrder: dto.sortOrder ?? 0,
      })
      .returning();
    return rows[0]!;
  }

  async update(serviceId: string, questionId: string, input: unknown) {
    await this.get(serviceId, questionId);
    const dto = parseOrThrow(updateQuestionSchema, input);
    const rows = await this.db()
      .update(serviceQuestions)
      .set({
        ...(dto.question !== undefined ? { question: dto.question } : {}),
        ...(dto.inputType !== undefined ? { inputType: dto.inputType } : {}),
        ...(dto.options !== undefined ? { options: dto.options } : {}),
        ...(dto.required !== undefined ? { required: dto.required } : {}),
        ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
      })
      .where(
        and(
          eq(serviceQuestions.id, questionId),
          eq(serviceQuestions.serviceId, serviceId),
        ),
      )
      .returning();
    return rows[0]!;
  }

  async remove(serviceId: string, questionId: string): Promise<void> {
    await this.get(serviceId, questionId);
    await this.db()
      .delete(serviceQuestions)
      .where(
        and(
          eq(serviceQuestions.id, questionId),
          eq(serviceQuestions.serviceId, serviceId),
        ),
      );
  }

  private async get(serviceId: string, questionId: string) {
    const row = await this.db()
      .select()
      .from(serviceQuestions)
      .where(
        and(
          eq(serviceQuestions.id, questionId),
          eq(serviceQuestions.serviceId, serviceId),
        ),
      )
      .limit(1)
      .then((rows) => rows[0]);
    if (!row) throw new NotFoundError('Question not found');
    return row;
  }
}
