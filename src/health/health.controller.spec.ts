import 'reflect-metadata';
import { describe, expect, it } from '@jest/globals';
import { ServiceUnavailableException } from '@nestjs/common';
import type { DbService } from '../db/db.service';
import { HealthController } from './health.controller';

function makeController(dbStatus: 'up' | 'down'): HealthController {
  const db = {
    probe: () =>
      dbStatus === 'up'
        ? Promise.resolve()
        : Promise.reject(new Error('connection refused')),
  } as unknown as DbService;
  return new HealthController(db);
}

describe('HealthController', () => {
  it('liveness returns ok regardless of database state', () => {
    const controller = makeController('down');
    expect(controller.liveness()).toEqual({ status: 'ok' });
  });

  it('readiness returns ok+up when the database answers', async () => {
    const controller = makeController('up');
    await expect(controller.readiness()).resolves.toEqual({
      status: 'ok',
      db: 'up',
    });
  });

  it('readiness throws 503 degraded when the database is unreachable', async () => {
    const controller = makeController('down');
    try {
      await controller.readiness();
      throw new Error('expected readiness to reject');
    } catch (err) {
      expect(err).toBeInstanceOf(ServiceUnavailableException);
      const exception = err as ServiceUnavailableException;
      expect(exception.getStatus()).toBe(503);
      expect(exception.getResponse()).toEqual({
        status: 'degraded',
        db: 'down',
      });
    }
  });
});
