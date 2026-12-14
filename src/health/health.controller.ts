import 'reflect-metadata';
import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { DbService } from '../db/db.service';

/**
 * Kubernetes-style health probes.
 *
 * - GET /health/liveness  → 200 always: the process is up and serving.
 * - GET /health/readiness → 200 when the database answers SELECT 1;
 *                           503 `{status:'degraded',db:'down'}` otherwise, so
 *                           orchestrators stop routing until the DB returns.
 */
@Controller('health')
export class HealthController {
  constructor(private readonly db: DbService) {}

  @Get('liveness')
  liveness(): { status: string } {
    return { status: 'ok' };
  }

  @Get('readiness')
  async readiness(): Promise<{ status: string; db: string }> {
    try {
      await this.db.probe();
      return { status: 'ok', db: 'up' };
    } catch {
      throw new ServiceUnavailableException({ status: 'degraded', db: 'down' });
    }
  }
}
