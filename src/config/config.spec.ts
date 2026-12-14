import { describe, expect, it } from '@jest/globals';
import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { describePrivateKeyShape, loadConfig } from './config';

const VALID_ENV = {
  NODE_ENV: 'development',
  PORT: '3000',
  DATABASE_URL: 'postgresql://dev:dev@localhost:5432/servio_test',
  TEST_DATABASE_URL: 'postgresql://dev:dev@localhost:5432/servio_test',
  BETTER_AUTH_SECRET: 'x'.repeat(32),
  BETTER_AUTH_URL: 'http://localhost:3000',
};

describe('loadConfig', () => {
  it('parses a valid development environment into AppConfig', () => {
    const config = loadConfig(VALID_ENV);

    expect(config.env).toBe('development');
    expect(config.isProd).toBe(false);
    expect(config.port).toBe(3000);
    expect(config.databaseUrl).toBe(VALID_ENV.DATABASE_URL);
    expect(config.betterAuth.secret).toBe(VALID_ENV.BETTER_AUTH_SECRET);
    expect(config.betterAuth.url).toBe('http://localhost:3000');
    expect(config.betterAuth.trustedOrigins).toEqual(
      expect.arrayContaining([
        'workerapp://',
        'customerapp://',
        'serviceapp://',
      ]),
    );
  });

  it('defaults missing optional variables', () => {
    const config = loadConfig({ ...VALID_ENV, RAZORPAY_KEY_ID: undefined });

    expect(config.razorpay.keyId).toBe('');
    expect(config.imagekit.publicKey).toBe('');
    expect(config.imagekit.privateKey).toBe('');
    expect(config.imagekit.urlEndpoint).toBe('');
    expect(config.redisUrl).toBe('');
  });

  it('parses trusted origins from a comma-separated variable', () => {
    const config = loadConfig({
      ...VALID_ENV,
      BETTER_AUTH_TRUSTED_ORIGINS:
        'https://app.servio.in, https://admin.servio.in',
    });

    expect(config.betterAuth.trustedOrigins).toEqual(
      expect.arrayContaining([
        'https://app.servio.in',
        'https://admin.servio.in',
      ]),
    );
  });

  it('keeps the Expo dev origins in development only', () => {
    expect(loadConfig(VALID_ENV).betterAuth.trustedOrigins).toContain(
      'expo://',
    );
    expect(
      loadConfig({
        ...VALID_ENV,
        NODE_ENV: 'production',
        BETTER_AUTH_SECRET: 's'.repeat(64),
        ENCRYPTION_KEY: 'e'.repeat(64),
      }).betterAuth.trustedOrigins,
    ).not.toContain('expo://');
  });

  it('fails fast when DATABASE_URL is missing', () => {
    const withoutDb: Record<string, string | undefined> = { ...VALID_ENV };
    delete withoutDb.DATABASE_URL;

    expect(() => loadConfig(withoutDb)).toThrow(/DATABASE_URL/);
  });

  it('rejects a malformed DATABASE_URL', () => {
    expect(() =>
      loadConfig({ ...VALID_ENV, DATABASE_URL: 'localhost:5432/servio' }),
    ).toThrow(/postgresql:\/\//);
  });

  it('rejects a malformed BETTER_AUTH_URL', () => {
    expect(() =>
      loadConfig({ ...VALID_ENV, BETTER_AUTH_URL: 'not a url' }),
    ).toThrow(/BETTER_AUTH_URL/);
  });

  it('lists *every* invalid field in one error, not just the first', () => {
    expect(() =>
      loadConfig({
        ...VALID_ENV,
        DATABASE_URL: 'nope',
        BETTER_AUTH_URL: 'nope too',
      }),
    ).toThrow(/(DATABASE_URL[\s\S]*BETTER_AUTH_URL)/);
  });

  it('coerces PORT from a numeric string', () => {
    expect(loadConfig({ ...VALID_ENV, PORT: '8080' }).port).toBe(8080);
  });

  it('rejects an out-of-range PORT', () => {
    expect(() => loadConfig({ ...VALID_ENV, PORT: '70000' })).toThrow();
  });

  describe('production rules', () => {
    it('requires a 32+ char BETTER_AUTH_SECRET in production', () => {
      expect(() =>
        loadConfig({
          ...VALID_ENV,
          NODE_ENV: 'production',
          BETTER_AUTH_SECRET: 'short',
        }),
      ).toThrow(/BETTER_AUTH_SECRET/);
    });

    it('accepts production with a strong secret and defaults log level to info', () => {
      const config = loadConfig({
        ...VALID_ENV,
        NODE_ENV: 'production',
        BETTER_AUTH_SECRET: 's'.repeat(64),
        ENCRYPTION_KEY: 'e'.repeat(64),
      });

      expect(config.isProd).toBe(true);
      expect(config.logLevel).toBe('info');
      expect(config.encryptionKey.length).toBeGreaterThanOrEqual(32);
    });
  });

  it('resolves development log level to debug by default', () => {
    expect(loadConfig(VALID_ENV).logLevel).toBe('debug');
  });

  it('defaults pretty logs on in development, off otherwise', () => {
    expect(loadConfig(VALID_ENV).prettyLogs).toBe(true);
    expect(loadConfig({ ...VALID_ENV, PRETTY_LOGS: 'false' }).prettyLogs).toBe(
      false,
    );
    expect(
      loadConfig({
        ...VALID_ENV,
        NODE_ENV: 'production',
        BETTER_AUTH_SECRET: 's'.repeat(64),
        ENCRYPTION_KEY: 'e'.repeat(64),
      }).prettyLogs,
    ).toBe(false);
  });

  /**
   * The service-account key reaches the process through `.env`, where the same
   * key ends up in one of three shapes depending on how it was copied. Each must
   * produce a PEM that `crypto` accepts; the bare body is the shape that used to
   * fail with `DECODER routines::unsupported`.
   */
  describe('private key normalization', () => {
    /*
     * A real throwaway key, generated at test time. A hand-written base64 blob
     * would not be a parseable RSA key, so it could not prove anything about the
     * normalization — and generation also keeps a credential out of the repo.
     */
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const BODY = PEM.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
    const wrapped = BODY.match(/.{1,64}/g)!;
    const ESCAPED = `-----BEGIN PRIVATE KEY-----\\n${wrapped.join('\\n')}\\n-----END PRIVATE KEY-----\\n`;
    const LITERAL = `-----BEGIN PRIVATE KEY-----\n${wrapped.join('\n')}\n-----END PRIVATE KEY-----\n`;

    const normalized = (privateKey: string) =>
      loadConfig({ ...VALID_ENV, FCM_PRIVATE_KEY: privateKey }).fcm.privateKey;

    it.each([
      ['escaped newlines', ESCAPED],
      ['literal newlines', LITERAL],
      ['bare base64 body', BODY],
      ['quoted bare body', `"${BODY}"`],
    ])('accepts a key stored with %s', (_label, value) => {
      expect(() => createPrivateKey(normalized(value))).not.toThrow();
    });

    it('normalizes every shape to the same key', () => {
      const keys = [ESCAPED, LITERAL, BODY].map((value) =>
        createPrivateKey(normalized(value))
          .export({ type: 'pkcs8', format: 'der' })
          .toString('base64'),
      );
      expect(new Set(keys).size).toBe(1);
    });

    it('leaves a non-base64 value untouched so it fails loudly', () => {
      const bogus = '/etc/secrets/service-account.json';
      expect(normalized(bogus)).toBe(bogus);
    });

    it('describes the key shape without exposing the key', () => {
      expect(describePrivateKeyShape(LITERAL)).toBe('PEM "PRIVATE KEY"');
      expect(describePrivateKeyShape(BODY)).toBe('bare base64 body');
      expect(describePrivateKeyShape('')).toBe('empty');
    });
  });

  it('honors an explicit LOG_LEVEL override', () => {
    expect(
      loadConfig({
        ...VALID_ENV,
        NODE_ENV: 'production',
        LOG_LEVEL: 'warn',
        ENCRYPTION_KEY: 'e'.repeat(64),
      }).logLevel,
    ).toBe('warn');
  });
});
