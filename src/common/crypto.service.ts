import 'reflect-metadata';
import { Inject, Injectable } from '@nestjs/common';
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  createHash,
} from 'node:crypto';
import { CONFIG } from '../config/config.module';
import type { AppConfig } from '../config/config';
import { InternalError } from '../common/errors';

/**
 * W04 — AES-256-GCM encryption at rest for PII (bank account numbers,
 * and later aadhaar — docs/04 §6 "PII: encrypted columns + key rotation").
 *
 * Format: `v1:<iv-hex>:<authTag-hex>:<ciphertext-hex>`. The key is derived
 * from ENCRYPTION_KEY via SHA-256 (a 32-byte key for AES-256). In production
 * ENCRYPTION_KEY is required (config fails fast); in dev/test it falls back to
 * a fixed derivation of BETTER_AUTH_SECRET so the flow works before provision.
 */
@Injectable()
export class CryptoService {
  private readonly key: Buffer;

  constructor(@Inject(CONFIG) private readonly config: AppConfig) {
    const source =
      this.config.encryptionKey ||
      (this.config.isProd ? '' : `dev:${this.config.betterAuth.secret}`);
    if (!source) {
      throw new InternalError(
        'ENCRYPTION_KEY is not configured and no fallback is available',
      );
    }
    this.key = createHash('sha256').update(source).digest();
  }

  /** Encrypts a plaintext string; ciphertext is hex + GCM tag, versioned. */
  encrypt(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    return [
      'v1',
      iv.toString('hex'),
      tag.toString('hex'),
      encrypted.toString('hex'),
    ].join(':');
  }

  /** Decrypts a value produced by `encrypt`. Throws on tamper/auth failure. */
  decrypt(value: string): string {
    const [version, ivHex, tagHex, dataHex] = value.split(':');
    if (version !== 'v1' || !ivHex || !tagHex || !dataHex) {
      throw new InternalError('Malformed encrypted value');
    }
    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.key,
      Buffer.from(ivHex, 'hex'),
    );
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  }

  /** Short masked display form — the only thing that leaves the API. */
  maskAccountNumber(plaintext: string): string {
    const visible = plaintext.length > 4 ? plaintext.slice(-4) : plaintext;
    return `•••• ${visible}`;
  }
}
