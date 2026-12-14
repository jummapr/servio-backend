import 'reflect-metadata';
import { describe, expect, it } from '@jest/globals';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../db/index';
import type { CatalogService } from '../catalog/catalog.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { CandidateProvider } from '../matching/candidate-provider.interface';
import type { BookingsService } from '../bookings/bookings.service';
import type { FlagGuardService } from '../admin/flag-guard.service';
import { RequestsService } from './requests.service';
import { ValidationError } from '../common/errors';

describe('RequestsService.validateAnswers', () => {
  function service(questionRows: Array<Record<string, unknown>>) {
    const db = {
      select: () => ({
        from: () => ({
          where: () => Promise.resolve(questionRows),
        }),
      }),
    } as unknown as NodePgDatabase<typeof schema>;
    return new RequestsService(
      { get: () => db } as never,
      {} as CatalogService,
      {} as NotificationsService,
      {} as CandidateProvider,
      {} as FlagGuardService,
      {} as BookingsService,
    );
  }

  it('accepts valid answers', async () => {
    const svc = service([
      {
        id: 'q1',
        required: true,
        inputType: 'select',
        options: ['1', '2', '3+'],
        question: 'How many taps?',
      },
    ]);
    await expect(
      svc.validateAnswers('svc', { q1: '1' }),
    ).resolves.toBeUndefined();
  });

  it('rejects a missing required answer', async () => {
    const svc = service([
      {
        id: 'q1',
        required: true,
        inputType: 'text',
        options: [],
        question: 'Brand?',
      },
    ]);
    await expect(svc.validateAnswers('svc', {})).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(svc.validateAnswers('svc', undefined)).rejects.toBeInstanceOf(
      ValidationError,
    );
  });

  it('rejects a select answer outside the options', async () => {
    const svc = service([
      {
        id: 'q1',
        required: true,
        inputType: 'select',
        options: ['1', '2'],
        question: 'Count?',
      },
    ]);
    await expect(
      svc.validateAnswers('svc', { q1: '9' }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('skips validation when the service has no questions', async () => {
    const svc = service([]);
    await expect(
      svc.validateAnswers('svc', undefined),
    ).resolves.toBeUndefined();
  });
});
