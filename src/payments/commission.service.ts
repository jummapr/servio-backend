import 'reflect-metadata';
import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DrizzleService } from '../db/drizzle.service';
import { services } from '../db/index';
import { NotFoundError } from '../common/errors';

export interface CommissionBreakdown {
  commissionPct: number;
  commissionPaisa: number;
  workerPaisa: number;
}

/**
 * P04 — the commission engine (docs/00 §6, docs/04 §3).
 *
 * Commission is snapped from the job's service at payment time, so later
 * admin changes never re-price past jobs. `commissionPaisa` is rounded to the
 * nearest paisa; the worker's earnings = amount - commission.
 */
@Injectable()
export class CommissionService {
  constructor(private readonly drizzle: DrizzleService) {}

  private db() {
    return this.drizzle.get();
  }

  async compute(
    serviceId: string,
    amountPaisa: number,
  ): Promise<CommissionBreakdown> {
    const [service] = await this.db()
      .select({ commissionPct: services.commissionPct })
      .from(services)
      .where(eq(services.id, serviceId))
      .limit(1);
    if (!service) throw new NotFoundError('Service not found');
    const pct = Number(service.commissionPct ?? 10);
    // Round-half-up to the nearest paisa: commission = amount * (pct/100)
    const commission = Math.round((amountPaisa * pct) / 100);
    return {
      commissionPct: pct,
      commissionPaisa: commission,
      workerPaisa: amountPaisa - commission,
    };
  }
}
