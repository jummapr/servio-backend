import 'reflect-metadata';
import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';
import { CONFIG } from '../config/config.module';
import { LOGGER } from '../config/config.module';
import type { AppConfig } from '../config/config';
import type { Logger } from 'pino';

const REQUEST_TIMEOUT_MS = 5_000;

/**
 * Thin, best-effort client for the Convex live projection.
 *
 * Convex is a mirror: PostgreSQL remains the transactional source of truth, so
 * a Convex outage must never fail a booking, payment or job transition. Every
 * call therefore has a short timeout, swallows errors and logs once per failure
 * class. When `CONVEX_URL`/`CONVEX_INTERNAL_SECRET` are not configured the
 * service is disabled and every method is a no-op.
 */
@Injectable()
export class ConvexService implements OnModuleDestroy {
  private readonly client: ConvexHttpClient | null;
  private readonly enabledFlag: boolean;
  private lastErrorAt = 0;

  constructor(
    @Inject(CONFIG) config: AppConfig,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {
    this.enabledFlag = config.convex.enabled;
    this.client = this.enabledFlag
      ? new ConvexHttpClient(config.convex.url, {
          skipConvexDeploymentUrlCheck: true,
          logger: false,
          fetch: (input, init) =>
            fetch(input, {
              ...init,
              signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            }),
        })
      : null;

    if (!this.enabledFlag) {
      this.logger.warn(
        'Convex sync disabled (CONVEX_URL / CONVEX_INTERNAL_SECRET not set)',
      );
    }
  }

  get enabled(): boolean {
    return this.enabledFlag && this.client !== null;
  }

  /**
   * Run a Convex query. Returns `null` when disabled or on any failure —
   * callers must provide a local fallback (the matching provider does).
   */
  async read<T>(
    name: string,
    args: Record<string, unknown>,
  ): Promise<T | null> {
    if (!this.client) return null;
    try {
      const ref = makeFunctionReference<'query', Record<string, unknown>, T>(
        name,
      );
      return await this.client.query(ref, args);
    } catch (error) {
      this.reportFailure(name, error);
      return null;
    }
  }

  /** Run a Convex mutation. Never throws. */
  async mutate<T>(
    name: string,
    args: Record<string, unknown>,
  ): Promise<T | null> {
    if (!this.client) return null;
    try {
      const ref = makeFunctionReference<'mutation', Record<string, unknown>, T>(
        name,
      );
      return await this.client.mutation(ref, args);
    } catch (error) {
      this.reportFailure(name, error);
      return null;
    }
  }

  onModuleDestroy(): void {
    this.client?.clearAuth();
  }

  private reportFailure(name: string, error: unknown): void {
    // Keep logs useful without turning a Convex hiccup into a log storm.
    const now = Date.now();
    if (now - this.lastErrorAt < 30_000) return;
    this.lastErrorAt = now;
    this.logger.warn(
      { err: error, fn: name },
      'Convex request failed (live projection will catch up on next sync)',
    );
  }
}
