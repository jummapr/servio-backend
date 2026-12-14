import 'reflect-metadata';
import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as admin from 'firebase-admin';
import { getMessaging } from 'firebase-admin/messaging';
import { CONFIG } from '../config/config.module';
import type { AppConfig } from '../config/config';
import { describePrivateKeyShape } from '../config/config';
import { ApnsService } from './apns.service';
import { DevicesService } from './devices.service';

/**
 * RT03 — push sender.
 *
 * The two platforms need different transports, and conflating them is the
 * classic source of a silent iOS failure:
 *   - Android devices hold an FCM registration token  -> FCM HTTP v1.
 *   - iOS devices hold a raw APNs device token        -> APNs directly.
 * FCM cannot deliver to an APNs token, so the platform column on the `devices`
 * row is what decides the route — never the shape of the token.
 *
 * When no provider credentials are configured (local dev, CI) every send is
 * logged instead, so the notification pipeline stays observable without
 * provisioning Firebase or an Apple account.
 */

/** Max tokens per FCM multicast call (FCM hard limit is 500). */
const FCM_BATCH_SIZE = 500;

/** Payload the client receives in `notification.request.content.data`. */
export interface PushPayload {
  title: string;
  body?: string;
  /** The backend notification `type` — drives the client's deep link. */
  type: string;
  data?: Record<string, unknown>;
}

/**
 * Deep-link target per notification type.
 *
 * Emitted as `url` in the push data, which is the single source of truth for
 * where a tapped notification lands — the client only allowlists and follows
 * it, so routing can never drift between the two apps.
 */
const ROUTE_BY_TYPE: Record<string, string> = {
  request_new: '/(tabs)',
  request_accepted: '/(tabs)/jobs',
  quote_approved: '/(tabs)/jobs',
  job_completed: '/(tabs)/jobs',
  payment_received: '/(tabs)/wallet',
  commission_dues: '/(tabs)/wallet',
  payout_requested: '/(tabs)/wallet',
  payout_approved: '/(tabs)/wallet',
  payout_processed: '/(tabs)/wallet',
  dues_cleared: '/(tabs)/wallet',
  request_expired: '/(tabs)/jobs',
  quote_expired: '/(tabs)/jobs',
};

/** Route for a notification, or null when tapping should just open the app. */
export function routeForNotification(
  type: string,
  data?: Record<string, unknown>,
): string | null {
  // A job-specific notification goes straight to that job when we know the id.
  const jobId = data?.jobId;
  if (
    typeof jobId === 'string' &&
    jobId.length > 0 &&
    ROUTE_BY_TYPE[type] === '/(tabs)/jobs'
  ) {
    return `/(tabs)/job/${jobId}`;
  }
  return ROUTE_BY_TYPE[type] ?? null;
}

@Injectable()
export class PushService implements OnModuleInit {
  private readonly logger = new Logger(PushService.name);
  private firebaseReady = false;

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly devices: DevicesService,
    private readonly apns: ApnsService,
  ) {}

  onModuleInit(): void {
    if (this.config.fcm.enabled) {
      // A malformed credential must not take the whole API down: this hook runs
      // at boot, so an uncaught throw here aborts every other module too. Push
      // is a best-effort side channel, so a bad key degrades to logged sends.
      try {
        // firebase-admin throws on a second initializeApp with the same name,
        // which is exactly what a hot reload or a test re-boot does.
        const [existing] = admin.getApps();
        if (!existing) {
          admin.initializeApp({
            credential: admin.cert({
              projectId: this.config.fcm.projectId,
              clientEmail: this.config.fcm.clientEmail,
              privateKey: this.config.fcm.privateKey,
            }),
          });
        }
        this.firebaseReady = true;
        this.logger.log(
          `FCM push enabled (project ${this.config.fcm.projectId})`,
        );
      } catch (err) {
        this.firebaseReady = false;
        this.logger.error(
          `FCM credentials were rejected — push is DISABLED (${err instanceof Error ? err.message : String(err)}). ` +
            'FCM_PRIVATE_KEY must be the service-account "private_key" PEM; the key shape was ' +
            `${describePrivateKeyShape(this.config.fcm.privateKey)}.`,
        );
      }
    } else {
      this.logger.warn(
        'FCM push disabled — set FCM_PROJECT_ID / FCM_CLIENT_EMAIL / FCM_PRIVATE_KEY to enable. Push will be logged only.',
      );
    }
    if (this.apns.enabled) {
      this.logger.log(
        `APNs push enabled (topic ${this.config.apns.bundleId}, ${this.config.apns.environment})`,
      );
    } else {
      this.logger.warn(
        'APNs push disabled — set APNS_KEY_ID / APNS_TEAM_ID / APNS_PRIVATE_KEY / APNS_BUNDLE_ID to enable iOS push. Push will be logged only.',
      );
    }
  }

  /**
   * Fan a notification out to every device a user has registered.
   *
   * Best-effort by contract: callers fire this with `.catch(() => undefined)`
   * so a push failure can never roll back the business transaction that
   * produced the notification. The in-app row and its Convex projection are
   * the durable channels; this is the wake-up.
   */
  async pushToUsers(userIds: string[], payload: PushPayload): Promise<void> {
    if (userIds.length === 0) return;
    const tokens = await this.devices.tokensFor(userIds);
    if (tokens.length === 0) return;

    const data: Record<string, unknown> = {
      ...(payload.data ?? {}),
      type: payload.type,
    };
    const url = routeForNotification(payload.type, payload.data);
    if (url) data.url = url;

    const android = tokens
      .filter((t) => t.platform === 'android')
      .map((t) => t.fcmToken);
    const ios = tokens
      .filter((t) => t.platform === 'ios')
      .map((t) => t.fcmToken);

    const dead: string[] = [];

    if (android.length > 0) {
      dead.push(...(await this.sendAndroid(android, payload, data)));
    }
    if (ios.length > 0) {
      const result = await this.apns.send(
        ios.map((token) => ({
          token,
          title: payload.title,
          body: payload.body,
          data,
        })),
      );
      dead.push(...result.dead);
    }

    if (dead.length > 0) {
      const removed = await this.devices.removeTokens(dead);
      this.logger.log(`pruned ${removed} dead push token(s)`);
    }
  }

  // ------------------------------------------------------------------
  private async sendAndroid(
    tokens: string[],
    payload: PushPayload,
    data: Record<string, unknown>,
  ): Promise<string[]> {
    if (!this.firebaseReady) {
      for (const token of tokens) {
        this.logger.log(
          `[dev-push] android:${token.slice(0, 12)}… → ${payload.title}`,
        );
      }
      return [];
    }

    const dead: string[] = [];
    for (let i = 0; i < tokens.length; i += FCM_BATCH_SIZE) {
      const batch = tokens.slice(i, i + FCM_BATCH_SIZE);
      try {
        const response = await getMessaging().sendEachForMulticast({
          tokens: batch,
          notification: { title: payload.title, body: payload.body },
          data: stringifyData(data),
          android: {
            priority: 'high',
            notification: {
              channelId: 'default',
              sound: 'default',
            },
          },
        });
        response.responses.forEach((result, index) => {
          const token = batch[index];
          if (!token) return;
          if (result.success) return;
          // Only permanent failures mean "this token is gone". Everything else
          // (network, throttling, internal) must be retried on a later send.
          if (isPermanentFcmError(result.error)) {
            dead.push(token);
          } else {
            this.logger.warn(
              `FCM transient failure: ${result.error?.message ?? 'unknown'}`,
            );
          }
        });
      } catch (err) {
        // A whole-batch failure is never fatal to the notification itself.
        this.logger.error(
          `FCM batch failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return dead;
  }
}

/**
 * FCM data values must all be strings. The client's typed payload uses numbers
 * (`distanceM`, `amountPaisa`), so they are stringified here and the client
 * narrows on parse.
 */
function stringifyData(data: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || value === null) continue;
    out[key] = typeof value === 'string' ? value : String(value);
  }
  return out;
}

/** The FCM error codes that mean the token can never receive again. */
function isPermanentFcmError(
  error: { code?: string } | null | undefined,
): boolean {
  if (!error?.code) return false;
  return (
    error.code === 'messaging/registration-token-not-registered' ||
    error.code === 'messaging/invalid-registration-token' ||
    error.code === 'messaging/invalid-argument'
  );
}
