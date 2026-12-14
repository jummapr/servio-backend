import 'reflect-metadata';
import { describe, expect, it } from '@jest/globals';
import { ChatService } from './chat.service';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../common/errors';
import { DrizzleService } from '../db/drizzle.service';

type Row = Record<string, unknown>;

/**
 * Stub exposing the Drizzle chain ChatService uses.
 * Call-order based: the 1st select+limit is the jobs lookup, the 2nd the
 * workers lookup (assertParticipant queries jobs then workers).
 */
class FakeChatDb {
  job: Row | null = {
    id: 'job1',
    customerId: 'customer1',
    workerId: 'worker_row_1',
    status: 'in_progress',
  };
  worker: Row | null = { id: 'worker_row_1', userId: 'worker1' };
  calls: Array<Record<string, unknown>> = [];
  private selectCount = 0;
  // Intercept the fluent chain: select().from().where().limit()
  select = () => ({
    from: () => ({
      where: () => ({
        limit: () => {
          this.selectCount++;
          if (this.selectCount === 2) {
            return Promise.resolve(this.worker ? [this.worker] : []);
          }
          return Promise.resolve(this.job ? [this.job] : []);
        },
      }),
    }),
  });

  insert = () => ({
    values: (v: Row) => ({
      returning: () => {
        const row = { ...v, id: 'm1', createdAt: new Date() };
        this.calls.push(row);
        return Promise.resolve([row]);
      },
    }),
  });

  update = () => ({
    set: () => ({
      where: () => ({
        returning: () => Promise.resolve([{ id: 'm1' }]),
      }),
    }),
  });
}

function makeChat(fake: FakeChatDb) {
  const drizzle = { get: () => fake } as unknown as DrizzleService;
  return new ChatService(drizzle);
}

describe('ChatService', () => {
  it('creates a message for the customer participant', async () => {
    const fake = new FakeChatDb();
    const out = await makeChat(fake).send('job1', 'customer1', '  hi worker  ');
    expect(out.text).toBe('hi worker');
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]).toMatchObject({
      jobId: 'job1',
      senderId: 'customer1',
    });
  });

  it('creates a message for the assigned worker participant', async () => {
    const fake = new FakeChatDb();
    const out = await makeChat(fake).send('job1', 'worker1', 'hello');
    expect(out.text).toBe('hello');
  });

  it('rejects an empty message', async () => {
    const fake = new FakeChatDb();
    await expect(
      makeChat(fake).send('job1', 'customer1', '   '),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('rejects a non-participant', async () => {
    const fake = new FakeChatDb();
    fake.worker = null; // no worker row → not a participant
    await expect(
      makeChat(fake).send('job1', 'stranger', 'hi'),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('throws NotFound for a missing job', async () => {
    const fake = new FakeChatDb();
    fake.job = null;
    await expect(
      makeChat(fake).send('job-x', 'customer1', 'hi'),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});
