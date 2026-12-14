import { z } from 'zod';
import { resolveTrustedOrigins } from './origins';

/**
 * Central, validated application configuration.
 *
 * Env vars are validated once at process start with Zod and the app fails
 * fast (throws with every invalid field listed) if anything is missing or
 * malformed.  Never read `process.env` directly in application code — inject
 * `AppConfig` instead.  `dotenv/config` is imported by the process entrypoints
 * so a local `.env` file populates `process.env` before this module runs.
 */

const envSchema = z.object({
  // --- Core ---
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).optional(),
  PRETTY_LOGS: z.enum(['true', 'false']).optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),

  // --- Database (your PostgreSQL instance; PostGIS recommended if supported) ---
  DATABASE_URL: z
    .string()
    .min(1, 'DATABASE_URL is required (set it in .env)')
    .refine(
      (v) =>
        v.startsWith('postgresql://') ||
        v.startsWith('postgres://') ||
        v.startsWith('postgresql+'),
      { message: 'DATABASE_URL must be a postgresql:// connection string' },
    ),
  TEST_DATABASE_URL: z.string().default(''),

  // --- Better Auth ---
  BETTER_AUTH_SECRET: z.string().default(''),
  BETTER_AUTH_URL: z
    .url('BETTER_AUTH_URL must be a valid absolute URL')
    .default('http://localhost:3000'),
  // Comma-separated origins of the *web* clients (dashboard). The React Native
  // apps' custom schemes are added in code — see config/origins.ts.
  BETTER_AUTH_TRUSTED_ORIGINS: z.string().default(''),

  // --- PII encryption (W04: bank account numbers at rest) ---
  // Required in production (fail-fast); dev/test fall back to a fixed key so
  // the flow works before the key is provisioned.
  ENCRYPTION_KEY: z.string().default(''),

  // --- SMS (phone OTP via Better Auth phoneNumber plugin; wire your provider
  //      in Phase 1 — both stay optional so foundations boot without SMS) ---
  MSG91_AUTH_KEY: z.string().default(''),
  TWILIO_ACCOUNT_SID: z.string().default(''),
  TWILIO_AUTH_TOKEN: z.string().default(''),
  TWILIO_PHONE_NUMBER: z.string().default(''),

  // --- Payments (Razorpay; lands in Phase 5, optional until then) ---
  RAZORPAY_KEY_ID: z.string().default(''),
  RAZORPAY_KEY_SECRET: z.string().default(''),
  RAZORPAY_WEBHOOK_SECRET: z.string().default(''),
  // Booking advance collected before a request is created (default ₹149).
  // Amount is snapshotted per booking, so changing this never re-prices an
  // existing booking.
  BOOKING_FEE_PAISA: z.coerce.number().int().min(1).default(14900),

  // --- Customer wallet (Razorpay top-ups + source refunds) ---
  WALLET_TOPUP_MIN_PAISA: z.coerce.number().int().min(1).default(1000),
  WALLET_TOPUP_MAX_PAISA: z.coerce.number().int().min(1).default(1000000),
  WALLET_MAX_BALANCE_PAISA: z.coerce.number().int().min(1).default(1000000),
  WALLET_WITHDRAWAL_MIN_PAISA: z.coerce.number().int().min(1).default(100),

  // --- Maps (Google; lands in Phase 1/6) ---
  GOOGLE_MAPS_API_KEY: z.string().default(''),

  // --- Push (RT03). Both providers are optional so the app still boots and
  //     degrades to dev logging when they are not provisioned.
  //     FCM_* — Firebase service account (Project settings > Service accounts).
  //     The client sends the raw FCM registration token on Android.
  FCM_PROJECT_ID: z.string().default(''),
  FCM_CLIENT_EMAIL: z.string().default(''),
  // The service-account private key. Newlines are usually stored escaped, so
  // they are normalized back before the SDK parses the PEM.
  FCM_PRIVATE_KEY: z.string().default(''),

  // APNS_* — Apple Push Notification service (iOS). The client sends the raw
  // APNs device token; FCM cannot deliver to those, so iOS goes direct.
  // APNS_KEY_ID / APNS_TEAM_ID come from the .p8 key's download page.
  // APNS_PRIVATE_KEY is the .p8 contents.
  // APNS_BUNDLE_ID is the iOS bundle identifier, sent as the `apns-topic`
  // header — it must match the built app exactly or Apple rejects the send.
  APNS_KEY_ID: z.string().default(''),
  APNS_TEAM_ID: z.string().default(''),
  APNS_PRIVATE_KEY: z.string().default(''),
  APNS_BUNDLE_ID: z.string().default(''),
  // 'sandbox' for Xcode dev builds, 'production' for TestFlight/App Store.
  APNS_ENVIRONMENT: z.enum(['sandbox', 'production']).default('production'),

  // --- Image storage (client-side uploads to ImageKit) ---
  // IMAGEKIT_PUBLIC_KEY   — public key sent with the upload form (e.g. "public_xxx").
  // IMAGEKIT_PRIVATE_KEY  — server-side only; used to HMAC-sign the upload token.
  // IMAGEKIT_URL_ENDPOINT — the https://ik.imagekit.io/<id> endpoint used to
  //                         build delivery URLs (filePath is appended to it).
  IMAGEKIT_PUBLIC_KEY: z.string().default(''),
  IMAGEKIT_PRIVATE_KEY: z.string().default(''),
  IMAGEKIT_URL_ENDPOINT: z.string().default(''),

  // --- Optional (Redis later; empty at MVP) ---
  REDIS_URL: z.string().default(''),

  // --- Convex (live real-time projection) ---
  // Empty CONVEX_URL disables the mirror entirely, so the API still boots in
  // environments that have not provisioned Convex yet.
  CONVEX_URL: z
    .string()
    .default('')
    .refine((v) => v === '' || /^https?:\/\//.test(v), {
      message: 'CONVEX_URL must be an http(s) URL',
    }),
  CONVEX_INTERNAL_SECRET: z.string().default(''),
});

type EnvOutput = z.infer<typeof envSchema>;
type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface AppConfig {
  /** Runtime environment: development | test | production */
  env: 'development' | 'test' | 'production';
  isProd: boolean;
  /** Bind port for the API process (default 3000). */
  port: number;
  logLevel: LogLevel;
  /** Human-readable (non-JSON) log output; only honored in development. */
  prettyLogs: boolean;
  databaseUrl: string;
  testDatabaseUrl: string;
  betterAuth: {
    secret: string;
    url: string;
    trustedOrigins: string[];
  };
  /** PII encryption key (AES-256-GCM) — required in production. */
  encryptionKey: string;
  sms: {
    msg91Key: string;
    twilio: { accountSid: string; authToken: string; phoneNumber: string };
  };
  razorpay: {
    keyId: string;
    keySecret: string;
    webhookSecret: string;
  };
  /** Advance collected before a request is created (paise). */
  bookingFeePaisa: number;
  /** Customer wallet limits (all paise). */
  wallet: {
    topupMinPaisa: number;
    topupMaxPaisa: number;
    maxBalancePaisa: number;
    withdrawalMinPaisa: number;
  };
  googleMapsApiKey: string;
  imagekit: {
    publicKey: string;
    privateKey: string;
    urlEndpoint: string;
  };
  /** Push providers (RT03). `enabled` is false until every required field is set. */
  fcm: {
    enabled: boolean;
    projectId: string;
    clientEmail: string;
    /** PEM with real newlines, ready for firebase-admin. */
    privateKey: string;
  };
  apns: {
    enabled: boolean;
    keyId: string;
    teamId: string;
    /** PEM with real newlines, ready for ES256 JWT signing. */
    privateKey: string;
    /** iOS bundle id, sent as the `apns-topic` header. */
    bundleId: string;
    environment: 'sandbox' | 'production';
  };
  redisUrl: string;
  /**
   * Live real-time projection. Disabled (url empty) until the Convex
   * deployment is configured; every caller treats it as best-effort.
   */
  convex: {
    enabled: boolean;
    url: string;
    internalSecret: string;
  };
}

/**
 * Load and validate configuration from the process environment.
 *
 * Fail-fast: either the whole shape is valid or a descriptive Error lists
 * every invalid field and the process exits — never a half-configured boot.
 */
export function loadConfig(
  env: Record<string, string | undefined> = process.env,
): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => {
        const path = issue.path.join('.') || '(top-level)';
        return `  - ${path}: ${issue.message}`;
      })
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  const e = parsed.data;

  if (e.NODE_ENV === 'production' && e.BETTER_AUTH_SECRET.length < 32) {
    throw new Error(
      'Invalid environment configuration:\n' +
        '  - BETTER_AUTH_SECRET: at least 32 chars when NODE_ENV=production (hint: openssl rand -base64 32)',
    );
  }

  if (e.NODE_ENV === 'production' && e.ENCRYPTION_KEY.length < 32) {
    throw new Error(
      'Invalid environment configuration:\n' +
        '  - ENCRYPTION_KEY: at least 32 chars when NODE_ENV=production (hint: openssl rand -base64 32)',
    );
  }

  return {
    env: e.NODE_ENV,
    isProd: e.NODE_ENV === 'production',
    port: e.PORT,
    logLevel: resolveLogLevel(e),
    prettyLogs: resolvePrettyLogs(e),
    databaseUrl: e.DATABASE_URL,
    testDatabaseUrl: e.TEST_DATABASE_URL,
    betterAuth: {
      secret: e.BETTER_AUTH_SECRET,
      url: e.BETTER_AUTH_URL,
      // Env-declared origins (web dashboard) + our native app schemes — see
      // config/origins.ts; the same list feeds CORS.
      trustedOrigins: resolveTrustedOrigins(
        e.BETTER_AUTH_TRUSTED_ORIGINS,
        e.NODE_ENV === 'production',
      ),
    },
    encryptionKey: e.ENCRYPTION_KEY,
    sms: {
      msg91Key: e.MSG91_AUTH_KEY,
      twilio: {
        accountSid: e.TWILIO_ACCOUNT_SID,
        authToken: e.TWILIO_AUTH_TOKEN,
        phoneNumber: e.TWILIO_PHONE_NUMBER,
      },
    },
    razorpay: {
      keyId: e.RAZORPAY_KEY_ID,
      keySecret: e.RAZORPAY_KEY_SECRET,
      webhookSecret: e.RAZORPAY_WEBHOOK_SECRET,
    },
    bookingFeePaisa: e.BOOKING_FEE_PAISA,
    wallet: {
      topupMinPaisa: e.WALLET_TOPUP_MIN_PAISA,
      topupMaxPaisa: e.WALLET_TOPUP_MAX_PAISA,
      maxBalancePaisa: e.WALLET_MAX_BALANCE_PAISA,
      withdrawalMinPaisa: e.WALLET_WITHDRAWAL_MIN_PAISA,
    },
    googleMapsApiKey: e.GOOGLE_MAPS_API_KEY,
    imagekit: {
      publicKey: e.IMAGEKIT_PUBLIC_KEY,
      privateKey: e.IMAGEKIT_PRIVATE_KEY,
      urlEndpoint: e.IMAGEKIT_URL_ENDPOINT,
    },
    fcm: {
      // All three or nothing — a half-configured FCM would fail every send.
      enabled:
        e.FCM_PROJECT_ID.length > 0 &&
        e.FCM_CLIENT_EMAIL.length > 0 &&
        e.FCM_PRIVATE_KEY.length > 0,
      projectId: e.FCM_PROJECT_ID,
      clientEmail: e.FCM_CLIENT_EMAIL,
      privateKey: normalizePrivateKey(e.FCM_PRIVATE_KEY),
    },
    apns: {
      // All four or nothing — a half-configured APNs would fail every send.
      enabled:
        e.APNS_KEY_ID.length > 0 &&
        e.APNS_TEAM_ID.length > 0 &&
        e.APNS_PRIVATE_KEY.length > 0 &&
        e.APNS_BUNDLE_ID.length > 0,
      keyId: e.APNS_KEY_ID,
      teamId: e.APNS_TEAM_ID,
      privateKey: normalizePrivateKey(e.APNS_PRIVATE_KEY),
      bundleId: e.APNS_BUNDLE_ID,
      environment: e.APNS_ENVIRONMENT,
    },
    redisUrl: e.REDIS_URL,
    convex: {
      enabled: Boolean(e.CONVEX_URL && e.CONVEX_INTERNAL_SECRET),
      url: e.CONVEX_URL,
      internalSecret: e.CONVEX_INTERNAL_SECRET,
    },
  };
}

const PEM_BODY = /^[A-Za-z0-9+/=\s]+$/;
const PEM_LABEL = /BEGIN ([A-Z0-9 ]+)-----/;

/**
 * Turn a private key from the environment into a real PEM.
 *
 * Both the Firebase SDK and `crypto.sign` need the armored form, but `.env`
 * files routinely hold one of three shapes, and only the first used to work:
 *
 *   1. the whole PEM with escaped newlines  ("-----BEGIN …\\nMIIE…\\n-----END …"),
 *   2. the base64 body alone, because the value was copied out of the service
 *      account JSON without its markers — this is what fails with
 *      `DECODER routines::unsupported` / "Failed to parse private key",
 *   3. the whole PEM with literal newlines in a multi-line value.
 *
 * A bare body is re-armored here rather than rejected, so a correct key pasted
 * the wrong way never costs a debugging session. Surrounding quotes, padding
 * whitespace, and line breaks inside the body are all removed.
 */
function normalizePrivateKey(raw: string): string {
  const trimmed = raw
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .trim();
  if (!trimmed) return '';

  // Case 1 and 3 — already armored; only the newline escapes need resolving.
  if (trimmed.includes('-----BEGIN')) {
    return trimmed.replace(/\\n/g, '\n');
  }

  // Case 2 — a bare base64 body, possibly with escaped or real line breaks
  // inside it. Those are removed before the shape check: a `\n` is not base64,
  // so testing first would classify a valid key as garbage.
  const body = trimmed.replace(/\\n/g, '').replace(/\s+/g, '');
  // Refuse anything that is not base64 so a genuinely wrong value (a path, a
  // placeholder) fails loudly instead of producing a PEM that cannot parse.
  if (!PEM_BODY.test(body)) return trimmed;
  const lines = body.match(/.{1,64}/g) ?? [];
  return `-----BEGIN PRIVATE KEY-----\n${lines.join('\n')}\n-----END PRIVATE KEY-----\n`;
}

/** The PEM label actually present, for diagnostics (never the key itself). */
export function describePrivateKeyShape(raw: string): string {
  if (!raw.trim()) return 'empty';
  const label = PEM_LABEL.exec(raw.replace(/\\n/g, '\n'));
  return label ? `PEM "${label[1]}"` : 'bare base64 body';
}

function resolveLogLevel(e: EnvOutput): LogLevel {
  if (e.LOG_LEVEL) return e.LOG_LEVEL;
  // Development defaults to debug output; test/production stay on info.
  return e.NODE_ENV === 'development' ? 'debug' : 'info';
}

function resolvePrettyLogs(e: EnvOutput): boolean {
  // An explicit PRETTY_LOGS always wins. Otherwise development defaults to
  // human-readable output (raw Pino JSON lines are unreadable in a terminal);
  // test/production always stay on JSON so log shippers can parse them.
  if (e.PRETTY_LOGS) return e.PRETTY_LOGS === 'true';
  return e.NODE_ENV === 'development';
}
