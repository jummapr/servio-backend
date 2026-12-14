import 'reflect-metadata';
import { describe, expect, it } from '@jest/globals';
import {
  ConflictError,
  ERROR_HTTP_STATUS,
  ErrorCodes,
  ForbiddenError,
  InternalError,
  NotFoundError,
  RateLimitError,
  UnauthorizedError,
  UnprocessableError,
  ValidationError,
  type ErrorCode,
} from './errors';

describe('AppError hierarchy', () => {
  const errorClasses = [
    ValidationError,
    UnauthorizedError,
    ForbiddenError,
    NotFoundError,
    ConflictError,
    UnprocessableError,
    RateLimitError,
    InternalError,
  ] as const;

  it.each(errorClasses)('%s carries its code, name, and message', (Klass) => {
    const error = new Klass('something went wrong');
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('something went wrong');
    expect(error.code).toBeDefined();
    expect(error.name).toBe(Klass.name);
  });

  it('every AppError code has a documented HTTP status', () => {
    const codes = errorClasses.map((k) => new k('x').code);
    for (const code of codes) {
      expect(ERROR_HTTP_STATUS[code]).toBeDefined();
    }
  });

  it('maps the documented error contract statuses exactly', () => {
    expect(ERROR_HTTP_STATUS).toEqual({
      [ErrorCodes.VALIDATION_ERROR]: 400,
      [ErrorCodes.UNAUTHORIZED]: 401,
      [ErrorCodes.FORBIDDEN]: 403,
      [ErrorCodes.NOT_FOUND]: 404,
      [ErrorCodes.CONFLICT]: 409,
      [ErrorCodes.UNPROCESSABLE]: 422,
      [ErrorCodes.RATE_LIMITED]: 429,
      [ErrorCodes.INTERNAL]: 500,
    });
  });

  it('carries details and an internal cause for logging', () => {
    const cause = new Error('under the hood');
    const error = new ValidationError('bad email', [{ field: 'email' }], cause);

    expect(error.details).toEqual([{ field: 'email' }]);
    expect(error.cause).toBe(cause);
  });

  it('ErrorCodes are distinct machine codes', () => {
    const values = Object.values(ErrorCodes) as ErrorCode[];
    expect(new Set(values).size).toBe(values.length);
  });
});
