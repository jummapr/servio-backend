import 'reflect-metadata';
import { describe, expect, it, jest } from '@jest/globals';
import type { Pool } from 'pg';
import type { DbService } from './db.service';
import { DrizzleService } from './drizzle.service';

function makeDbService(pool: Pool): DbService {
  return { pool: () => pool } as unknown as DbService;
}

describe('DrizzleService', () => {
  it('creates the Drizzle handle lazily and returns the same instance', () => {
    const pool = {} as unknown as Pool;
    const drizzleService = new DrizzleService(makeDbService(pool));

    const first = drizzleService.get();
    const second = drizzleService.get();

    expect(first).toBe(second);
    expect(first).toBeDefined();
  });

  it('builds the handle over the shared pool from DbService', () => {
    const pool = {} as unknown as Pool;
    const drizzleService = new DrizzleService(makeDbService(pool));

    expect(drizzleService.get()).toBeDefined();
  });

  it('delegates an execute() call through the underlying pool', async () => {
    const executeMock = jest
      .fn()
      .mockResolvedValue({ rows: [{ now: new Date() }] });
    const pool = { query: executeMock } as unknown as Pool;
    const drizzleService = new DrizzleService(makeDbService(pool));

    const result = await drizzleService.get().execute('SELECT now()');

    expect(result).toBeDefined();
    expect(executeMock).toHaveBeenCalled();
  });
});
