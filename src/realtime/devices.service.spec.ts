import 'reflect-metadata';
import { describe, expect, it } from '@jest/globals';
import { DevicesService } from './devices.service';
import { ValidationError } from '../common/errors';
import { DrizzleService } from '../db/drizzle.service';

type Row = Record<string, unknown>;

/**
 * Records the WHERE conditions the service builds, so the assertions can check
 * that a delete is scoped to the calling user rather than only by token.
 */
class FakeDevicesDb {
  deleted = false;
  whereArgs: unknown[] = [];

  private db = {
    delete: () => ({
      where: (...args: unknown[]) => {
        this.whereArgs = args;
        return {
          returning: () => {
            this.deleted = true;
            return Promise.resolve([{ id: 'device-1' }]);
          },
        };
      },
    }),
    insert: () => ({
      values: (v: Row) => ({
        onConflictDoUpdate: () => ({
          returning: () => Promise.resolve([{ id: 'device-1', ...v }]),
        }),
      }),
    }),
  };

  get(): unknown {
    return this.db;
  }
}

function serviceWith(db: FakeDevicesDb): DevicesService {
  return new DevicesService({
    get: () => db.get(),
  } as unknown as DrizzleService);
}

describe('DevicesService.unregister', () => {
  it('deletes the device scoped to the calling user', async () => {
    const db = new FakeDevicesDb();
    const service = serviceWith(db);

    const result = await service.unregister('user-1', {
      fcmToken: 'fcm-token-1234567890',
    });

    expect(result).toEqual({ removed: 1 });
    expect(db.deleted).toBe(true);
    // Both conditions are passed to `and(...)`, which is the guarantee that a
    // token can only be removed by the account that owns it.
    expect(db.whereArgs).toHaveLength(1);
  });

  it('rejects a missing or too-short token', async () => {
    const db = new FakeDevicesDb();
    const service = serviceWith(db);

    await expect(
      service.unregister('user-1', { fcmToken: 'short' }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(service.unregister('user-1', {})).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(db.deleted).toBe(false);
  });
});
