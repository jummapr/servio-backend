import 'reflect-metadata';
import { describe, expect, it } from '@jest/globals';
import {
  ArgumentsHost,
  BadRequestException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import type { AppConfig } from '../../config/config';
import {
  ConflictError,
  ForbiddenError,
  InternalError,
  NotFoundError,
  RateLimitError,
  UnauthorizedError,
  UnprocessableError,
  ValidationError,
} from '../errors';
import { AllExceptionsFilter } from './all-exceptions.filter';

function testConfig(isProd = false): AppConfig {
  return {
    env: isProd ? 'production' : 'test',
    isProd,
    port: 3000,
    logLevel: 'info',
    prettyLogs: false,
    databaseUrl: 'postgresql://u:p@localhost:5432/servio_test',
    testDatabaseUrl: '',
    betterAuth: {
      secret: 'x'.repeat(32),
      url: 'http://localhost:3000',
      trustedOrigins: [],
    },
    sms: {
      msg91Key: '',
      twilio: { accountSid: '', authToken: '', phoneNumber: '' },
    },
    razorpay: { keyId: '', keySecret: '', webhookSecret: '' },
    googleMapsApiKey: '',
    imagekit: {
      publicKey: '',
      privateKey: '',
      urlEndpoint: '',
    },
    fcm: {
      enabled: false,
      projectId: '',
      clientEmail: '',
      privateKey: '',
    },
    apns: {
      enabled: false,
      keyId: '',
      teamId: '',
      privateKey: '',
      bundleId: '',
      environment: 'production',
    },
    redisUrl: '',
  };
}

class RecordingLogger {
  logs: unknown[] = [];
  error(message: unknown, ...rest: unknown[]) {
    this.logs.push({ message, rest });
  }
  // satisfy LoggerService surface
  log() {}
  warn() {}
  debug() {}
  verbose() {}
  fatal() {}
}

interface MockResponse {
  status(this: MockResponse, code: number): MockResponse;
  json(this: MockResponse, payload: unknown): MockResponse;
}

function capture(exception: unknown, isProd = false) {
  let status!: number;
  let body: unknown;
  const response: MockResponse = {
    status(code: number) {
      status = code;
      return this;
    },
    json(payload: unknown) {
      body = payload;
      return this;
    },
  };
  const host: ArgumentsHost = {
    switchToHttp: () => ({
      getResponse: () => response,
    }),
  } as ArgumentsHost;

  const logger = new RecordingLogger();
  const filter = new AllExceptionsFilter(logger, testConfig(isProd));
  filter.catch(exception, host);

  return { status, body, loggedError: logger.logs[0] };
}

describe('AllExceptionsFilter', () => {
  describe('AppError mapping', () => {
    const cases: Array<[unknown, string, number]> = [
      [new ValidationError('bad input'), 'VALIDATION_ERROR', 400],
      [new UnauthorizedError('no session'), 'UNAUTHORIZED', 401],
      [new ForbiddenError('no role'), 'FORBIDDEN', 403],
      [new NotFoundError('missing'), 'NOT_FOUND', 404],
      [new ConflictError('taken'), 'CONFLICT', 409],
      [new UnprocessableError('out of band'), 'UNPROCESSABLE', 422],
      [new RateLimitError('slow down'), 'RATE_LIMITED', 429],
    ];

    it.each(cases)('maps %s to %s/%d', (error, code, status) => {
      const result = capture(error);
      expect(result.status).toBe(status);
      expect(result.body).toEqual({
        error: { code, message: expect.any(String) },
      });
      expect(result.loggedError).toBeUndefined(); // <500 is not logged at error
    });

    it('includes structured details when provided', () => {
      const result = capture(
        new ValidationError('bad', [
          { field: 'email', message: 'Invalid format' },
        ]),
      );
      expect(result.body).toEqual({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'bad',
          details: [{ field: 'email', message: 'Invalid format' }],
        },
      });
    });
  });

  describe('Nest HttpException mapping', () => {
    it('maps a 404 to NOT_FOUND', () => {
      const result = capture(new NotFoundException('nope'));
      expect(result.status).toBe(404);
      expect(result.body).toEqual({
        error: { code: 'NOT_FOUND', message: 'nope' },
      });
    });

    it('maps a general 400 to VALIDATION_ERROR with details from zod-style bodies', () => {
      const withMessageArray = new BadRequestException({
        statusCode: 400,
        message: ['email must be valid', 'phone required'],
        error: 'Bad Request',
      });
      const result = capture(withMessageArray);
      expect(result.status).toBe(400);
      expect(result.body).toEqual({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'email must be valid, phone required',
          details: [
            { message: 'email must be valid' },
            { message: 'phone required' },
          ],
        },
      });
    });
  });

  describe('unknown errors never leak internals', () => {
    it('returns generic 500 in production and logs the real error', () => {
      const boom = new Error('secret db password=abc');
      const result = capture(boom, true);
      expect(result.status).toBe(500);
      expect(result.body).toEqual({
        error: { code: 'INTERNAL', message: 'Internal server error' },
      });
      expect(result.loggedError).toBeDefined();
      expect(JSON.stringify(result.loggedError)).toContain(
        'secret db password',
      );
    });

    it('includes the message in non-prod for debuggability', () => {
      const result = capture(new Error('the thing broke'), false);
      expect(result.body).toEqual({
        error: { code: 'INTERNAL', message: 'the thing broke' },
      });
    });

    it('maps InternalError to 500 without exposing details', () => {
      const result = capture(new InternalError('top secret'), true);
      expect(result.status).toBe(500);
      expect(result.body).toEqual({
        error: { code: 'INTERNAL', message: 'Internal server error' },
      });
    });
  });

  describe('HttpException with object body', () => {
    it('maps 422 to UNPROCESSABLE', () => {
      const result = capture(new HttpException('semantic', 422));
      expect(result.status).toBe(422);
      expect(result.body).toEqual({
        error: { code: 'UNPROCESSABLE', message: 'semantic' },
      });
    });
  });
});
