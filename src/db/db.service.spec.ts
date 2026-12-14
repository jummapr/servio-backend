import 'reflect-metadata';
import { describe, expect, it } from '@jest/globals';
import type { AppConfig } from '../config/config';
import { DbService } from './db.service';

/** An AppConfig whose DATABASE_URL points at a port nothing listens on. */
function configWithUnreachableDb(): AppConfig {
  return {
    env: 'test',
    isProd: false,
    port: 3000,
    logLevel: 'info',
    prettyLogs: false,
    databaseUrl: 'postgresql://nobody:nothing@127.0.0.1:1/servio_test',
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

describe('DbService', () => {
  it('creates the pool lazily and returns the same instance', () => {
    const db = new DbService(configWithUnreachableDb());

    const first = db.pool();
    const second = db.pool();

    expect(first).toBe(second);
  });

  it('probe() rejects when the database is unreachable (readiness → 503)', async () => {
    const db = new DbService(configWithUnreachableDb());

    await expect(db.probe()).rejects.toThrow();
  });

  it('onApplicationShutdown closes a previously created pool', async () => {
    const db = new DbService(configWithUnreachableDb());
    db.pool();

    await expect(db.onApplicationShutdown()).resolves.toBeUndefined();
  });
});
