import 'reflect-metadata';
import { describe, expect, it } from '@jest/globals';
import type { AppConfig } from '../config/config';
import { CryptoService } from './crypto.service';
import { InternalError } from './errors';

const TEST_KEY = 'test-encryption-key-0123456789abcdef';

function makeConfig(): AppConfig {
  return {
    env: 'test',
    isProd: false,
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
    encryptionKey: TEST_KEY,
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

describe('CryptoService', () => {
  it('round-trips an account number', () => {
    const svc = new CryptoService(makeConfig());
    const encrypted = svc.encrypt('50100234567890');
    expect(encrypted).not.toContain('50100234567890');
    expect(svc.decrypt(encrypted)).toBe('50100234567890');
  });

  it('produces unique ciphertexts for the same plaintext (random IV)', () => {
    const svc = new CryptoService(makeConfig());
    expect(svc.encrypt('1234567890')).not.toBe(svc.encrypt('1234567890'));
  });

  it('rejects a tampered ciphertext (GCM auth)', () => {
    const svc = new CryptoService(makeConfig());
    const encrypted = svc.encrypt('0012345678');
    const tampered =
      encrypted.slice(0, -2) + (encrypted.endsWith('00') ? '11' : '00');
    expect(() => svc.decrypt(tampered)).toThrow();
  });

  it('throws on a malformed value', () => {
    const svc = new CryptoService(makeConfig());
    expect(() => svc.decrypt('garbage')).toThrow(InternalError);
  });

  it('masks account numbers (only last 4 visible)', () => {
    const svc = new CryptoService(makeConfig());
    expect(svc.maskAccountNumber('50100123456789')).toBe('•••• 6789');
  });
});
