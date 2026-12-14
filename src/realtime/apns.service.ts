import 'reflect-metadata';
import { createSign } from 'node:crypto';
import * as http2 from 'node:http2';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { CONFIG } from '../config/config.module';
import type { AppConfig } from '../config/config';

/**
 * RT03 — APNs provider for iOS.
 *
 * Why this exists alongside FCM: the client obtains its iOS token from
 * `getDevicePushTokenAsync()`, which on iOS returns a raw **APNs** device token.
 * FCM HTTP v1 can only deliver to FCM tokens, so Android and iOS need two
 * genuinely different transports. Mixing them up is the classic way to get a
 * "push works on Android, silently does nothing on iOS" bug.
 *
 * Implemented directly on Node's http2 + crypto rather than pulling in an APNs
 * SDK: the wire protocol is small (one ES256 JWT, one HTTP/2 POST), and doing
 * it by hand keeps the dependency surface at `firebase-admin` only.
 */

/** Apple requires a new provider token at most once an hour; refresh well inside. */
const TOKEN_TTL_SECONDS = 50 * 60;
const REQUEST_TIMEOUT_MS = 10_000;

export interface ApnsMessage {
  token: string;
  title: string;
  body?: string;
  data?: Record<string, unknown>;
}

export interface ApnsResult {
  /** Tokens Apple permanently rejected — 410 Gone / BadDeviceToken / unregistered. */
  dead: string[];
  sent: number;
}

interface ApnsJwt {
  header: string;
  payload: string;
  signature: string;
}

@Injectable()
export class ApnsService {
  private readonly logger = new Logger(ApnsService.name);
  /** Cached provider token, regenerated before Apple's 1h expiry. */
  private jwt: { value: string; issuedAt: number } | null = null;

  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  get enabled(): boolean {
    return this.config.apns.enabled;
  }

  /**
   * Send one alert per device. APNs is per-token (no multicast), so this is
   * concurrent rather than batched; notifications fan-out is bounded by the
   * number of devices a user has, which is small.
   */
  async send(messages: ApnsMessage[]): Promise<ApnsResult> {
    if (!this.enabled || messages.length === 0) {
      return { dead: [], sent: 0 };
    }
    const providerToken = this.getProviderToken();
    if (!providerToken) {
      this.logger.warn(
        'APNs enabled but provider token could not be signed — skipping',
      );
      return { dead: [], sent: 0 };
    }

    const results = await Promise.allSettled(
      messages.map((message) => this.sendOne(providerToken, message)),
    );

    const dead: string[] = [];
    let sent = 0;
    results.forEach((result, index) => {
      const token = messages[index]?.token;
      if (!token) return;
      if (result.status === 'rejected') {
        this.logger.warn(
          `APNs send failed for ${token.slice(0, 12)}…: ${String(result.reason)}`,
        );
        return;
      }
      if (result.value.dead) dead.push(token);
      else sent += 1;
    });

    if (dead.length > 0) {
      this.logger.warn(`APNs reported ${dead.length} dead token(s) — pruning`);
    }
    return { dead, sent };
  }

  // ------------------------------------------------------------------
  private sendOne(
    providerToken: string,
    message: ApnsMessage,
  ): Promise<{ dead: boolean }> {
    const host =
      this.config.apns.environment === 'sandbox'
        ? 'https://api.sandbox.push.apple.com'
        : 'https://api.push.apple.com';

    const body = JSON.stringify({
      aps: {
        alert: { title: message.title, body: message.body ?? '' },
        sound: 'default',
        // Let the OS re-badge the app icon from the unread count we send.
        'thread-id': 'servio-jobs',
      },
      // Custom keys sit alongside `aps` and arrive verbatim in
      // `notification.request.content.data` on the client.
      ...(message.data ?? {}),
    });

    return new Promise((resolve, reject) => {
      const client = http2.connect(host);
      const timer = setTimeout(() => {
        client.close();
        reject(new Error('APNs request timed out'));
      }, REQUEST_TIMEOUT_MS);

      client.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });

      const req = client.request({
        ':method': 'POST',
        ':path': `/3/device/${message.token}`,
        authorization: `bearer ${providerToken}`,
        'apns-topic': this.bundleId(),
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'content-type': 'application/json',
      });

      let status = 0;
      let responseBody = '';
      req.setEncoding('utf8');
      req.on('response', (headers) => {
        status = Number(headers[':status'] ?? 0);
      });
      req.on('data', (chunk: string) => {
        responseBody += chunk;
      });
      req.on('end', () => {
        clearTimeout(timer);
        client.close();
        if (status === 200) {
          resolve({ dead: false });
          return;
        }
        // 410 Gone, and the 400-level "BadDeviceToken"/"DeviceTokenNotForTopic"
        // family, all mean the token can never receive again.
        const reason = safeReason(responseBody);
        const dead =
          status === 410 ||
          reason === 'BadDeviceToken' ||
          reason === 'DeviceTokenNotForTopic' ||
          reason === 'Unregistered';
        if (status === 429 || status === 500 || status === 503) {
          this.logger.warn(
            `APNs transient ${status} (${reason ?? 'unknown'}) — token kept`,
          );
        } else if (status !== 410 && !dead) {
          this.logger.warn(
            `APNs rejected ${status} for ${message.token.slice(0, 12)}…: ${reason ?? responseBody}`,
          );
        }
        resolve({ dead });
      });
      req.on('error', (err) => {
        clearTimeout(timer);
        client.close();
        reject(err);
      });

      req.end(body);
    });
  }

  /**
   * ES256 JWT: header {alg:ES256,kid:<keyId>}, payload {iss:<teamId>,iat:<now>},
   * signed with the .p8 key. Cached for 50 minutes, comfortably inside Apple's
   * one-hour ceiling (and tolerant of minor clock skew).
   */
  private getProviderToken(): string | null {
    const now = Math.floor(Date.now() / 1000);
    if (this.jwt && now - this.jwt.issuedAt < TOKEN_TTL_SECONDS) {
      return this.jwt.value;
    }
    const { keyId, teamId, privateKey } = this.config.apns;
    try {
      const unsigned = `${base64Url(JSON.stringify({ alg: 'ES256', kid: keyId }))}.${base64Url(
        JSON.stringify({ iss: teamId, iat: now }),
      )}`;
      const signer = createSign('SHA256');
      signer.update(unsigned);
      signer.end();
      // Apple's .p8 is a PKCS#8 PEM; the DER signature is already in the
      // raw r||s form ES256 requires, so it is not re-encoded.
      const signature = signer.sign({
        key: privateKey,
        dsaEncoding: 'ieee-p1363',
      });
      const value = `${unsigned}.${base64Url(signature.toString('base64'))}`;
      this.jwt = { value, issuedAt: now };
      return value;
    } catch (err) {
      this.logger.error(
        `APNs provider token signing failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /**
   * The app's bundle id is the `apns-topic` header. Configurable so the same
   * backend can serve a dev and production app without a code change.
   */
  private bundleId(): string {
    return this.config.apns.bundleId;
  }
}

function base64Url(input: string | Buffer): string {
  const b64 = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return b64
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function safeReason(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { reason?: unknown };
    return typeof parsed.reason === 'string' ? parsed.reason : null;
  } catch {
    return null;
  }
}
