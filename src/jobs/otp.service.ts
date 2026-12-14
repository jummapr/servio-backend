import 'reflect-metadata';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { CryptoService } from '../common/crypto.service';

export const OTP_TTL_MS = 5 * 60_000; // 5 min, docs/05 §7
export const OTP_MAX_ATTEMPTS = 3;

export interface OtpBundle {
  plain: string; // what the customer reveals / worker enters
  hash: string; // sha256(salt + plain) — verification at rest
  enc: string; // AES-GCM so the customer can reveal it later
  expiresAt: Date;
}

/**
 * J04/J05 — the OTP trust system.
 *
 * Codes are 6 digits, valid 5 minutes, max 3 verify attempts. At rest we keep
 * both a salted SHA-256 hash (verification) and an AES-GCM encryption (the
 * customers' reveal endpoint must be able to show the code again) — never a
 * plaintext column. Verification is constant-time against the hash.
 */
@Injectable()
export class OtpService {
  constructor(private readonly crypto: CryptoService) {}

  generate(): OtpBundle {
    const plain = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const salt = randomBytes(12).toString('hex');
    return {
      plain,
      hash: `${salt}:${this.hashWithSalt(salt, plain)}`,
      enc: this.crypto.encrypt(plain),
      expiresAt: new Date(Date.now() + OTP_TTL_MS),
    };
  }

  /** Constant-time compare of a candidate against a stored `salt:hash`. */
  verify(candidate: string, storedHash: string): boolean {
    const [salt, hash] = storedHash.split(':');
    if (!salt || !hash) return false;
    return timingSafeEqualHex(this.hashWithSalt(salt, candidate), hash);
  }

  /** Reveal the plain code (customer side) — decrypts the AES-GCM value. */
  decrypt(enc: string): string {
    return this.crypto.decrypt(enc);
  }

  private hashWithSalt(salt: string, plain: string): string {
    return createHash('sha256').update(`${salt}:${plain}`).digest('hex');
  }
}

function timingSafeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length) return false;
  let diff = 0;
  for (let i = 0; i < bufA.length; i++) diff |= bufA[i]! ^ bufB[i]!;
  return diff === 0;
}
