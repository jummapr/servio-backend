import { describe, expect, it } from '@jest/globals';
import pino from 'pino';
import { AppConfig } from '../config/config';
import { buildLogger, ServioLogger, SENSITIVE_PATHS } from './logger.service';

function captureLogger(config: Partial<AppConfig> = {}) {
  const lines: string[] = [];
  const stream = {
    write(msg: string) {
      lines.push(msg);
    },
  };
  const base: AppConfig = {
    env: 'test',
    isProd: false,
    port: 3000,
    logLevel: 'debug',
    prettyLogs: false,
    databaseUrl: 'postgresql://dev:dev@localhost:5432/servio_test',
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
    redisUrl: '',
    ...config,
  };
  const logger = buildLogger(base, stream);
  return { logger, lines, base };
}

function parseLines(lines: string[]): Record<string, unknown>[] {
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe('buildLogger', () => {
  it('emits JSON lines seeded with process/service metadata', () => {
    const { logger, lines } = captureLogger();

    logger.info('hello');

    const parsed = parseLines(lines);
    expect(parsed[0]).toMatchObject({
      msg: 'hello',
      env: 'test',
      service: 'servio-backend',
      level: 30, // pino info
    });
    expect(typeof parsed[0]?.time).toBe('string');
    expect(typeof parsed[0]?.pid).toBe('number');
  });

  it('redacts sensitive fields before writing', () => {
    const { logger, lines } = captureLogger();

    logger.info(
      { password: 'hunter2', account_number: '123456', keep: 'visible' },
      'with secrets',
    );

    const parsed = parseLines(lines);
    expect(parsed[0]).toMatchObject({
      keep: 'visible',
      password: '[Redacted]',
      account_number: '[Redacted]',
    });
    expect(JSON.stringify(parsed[0])).not.toContain('hunter2');
    expect(JSON.stringify(parsed[0])).not.toContain('123456');
  });

  it('redacts nested sensitive paths via wildcard', () => {
    const { logger, lines } = captureLogger();

    logger.info({ user: { token: 'abc.def', name: 'app' } }, 'context');

    const parsed = parseLines(lines);
    expect(parsed[0]!.user).toMatchObject({ token: '[Redacted]', name: 'app' });
  });

  it('does not write below the configured level', () => {
    const { logger, lines } = captureLogger({ logLevel: 'warn' });

    logger.info('should not appear');
    logger.warn('appears');

    const parsed = parseLines(lines);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ msg: 'appears' });
  });

  it('SENSITIVE_PATHS covers the credentials that must never leak', () => {
    const joined = SENSITIVE_PATHS.join('\n');
    expect(joined).toContain('authorization');
    expect(joined).toContain('cookie');
    expect(joined).toContain('token');
    expect(joined).toContain('aadhaar');
    expect(joined).toContain('account_number');
  });
});

describe('ServioLogger (NestJS LoggerService adapter)', () => {
  it('implements the LoggerService surface over Pino', () => {
    const { logger, lines } = captureLogger();
    const service = new ServioLogger(logger);

    service.info('app started');
    service.warn('disk almost full');
    service.error(new Error('boom'), 'failed');

    const parsed = parseLines(lines);
    expect(parsed[0]).toMatchObject({ msg: 'app started' });
    expect(parsed[1]).toMatchObject({ msg: 'disk almost full' });
    expect(parsed[2]).toMatchObject({ msg: 'boom' });
    expect(parsed[2]!.err).toMatchObject({ type: 'Error', message: 'boom' });
  });

  it('child() produces a logger bound to a context name', () => {
    const { logger, lines } = makeRaw();

    const child = logger.child({ context: 'DbPool' });
    child.info('connected');

    const parsedLines = lines.map(
      (l) => JSON.parse(l) as Record<string, unknown>,
    );
    expect(parsedLines[0]).toMatchObject({ context: 'DbPool' });
  });
});

function makeRaw(): { logger: pino.Logger; lines: string[] } {
  const lines: string[] = [];
  const logger = pino(
    { level: 'debug', messageKey: 'msg' },
    {
      write(msg: string) {
        lines.push(msg);
      },
    },
  );
  return { logger, lines };
}
