import 'reflect-metadata';
import 'dotenv/config';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { phoneNumber } from 'better-auth/plugins/phone-number';
import { twoFactor } from 'better-auth/plugins/two-factor';
import { bearer } from 'better-auth/plugins/bearer';
import { jwt } from 'better-auth/plugins/jwt';
import type { Session } from 'better-auth/types';
import { db } from '../db/connection';
import { auditLog } from '../db/index';
import { resolveTrustedOrigins } from '../config/origins';

/**
 * Better Auth configuration — SERVIO is a mobile-OTP-first marketplace.
 *
 * Auth flow: phone OTP (customers + workers) via the phoneNumber plugin;
 * admins additionally enroll TOTP 2FA and may sign in with email+password
 * (A01). Customer/worker sign-up stays phone-OTP-only — email sign-up yields
 * `role=customer` (server-managed), so it can't be used to gain admin.
 *
 * SMS delivery picks a provider from the environment: Twilio when
 * TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN / TWILIO_PHONE_NUMBER are all set,
 * otherwise MSG91 when MSG91_AUTH_KEY is set, otherwise the OTP is printed to
 * the terminal (`[dev-otp] …`) so the flow stays testable without SMS.
 * `SMS_LOG_OTP=true` forces terminal logging even when credentials exist —
 * a testing switch, not a delivery path.
 *
 * CLI note: this file is also executed by
 * `npx @better-auth/cli generate --output src/db/auth-schema.ts`, so it reads
 * the env directly rather than Nest's DI.
 */
export const auth = betterAuth({
  appName: 'SERVIO',
  baseURL: process.env.BETTER_AUTH_URL ?? 'http://localhost:3000',
  secret: process.env.BETTER_AUTH_SECRET,
  database: drizzleAdapter(db, { provider: 'pg' }),
  trustedOrigins: resolveTrustedOrigins(
    process.env.BETTER_AUTH_TRUSTED_ORIGINS,
    process.env.NODE_ENV === 'production',
  ),

  user: {
    additionalFields: {
      role: {
        type: 'string',
        required: false,
        input: false,
        defaultValue: 'customer', // customer | worker | admin
      },
      status: {
        type: 'string',
        required: false,
        input: false,
        defaultValue: 'active', // active | blocked | deleted
      },
      // avatarUrl/language are user-editable via PATCH /api/v1/users/me (U04),
      // so they are client-inputtable; role/status stay server-managed above.
      avatarUrl: {
        type: 'string',
        required: false,
        input: true,
      },
      language: {
        type: 'string',
        required: false,
        input: true,
        defaultValue: 'en',
      },
    },
  },

  // Keep active customers signed in: Better Auth still expiries an unused
  // session after the default seven days, but any authenticated request after
  // `updateAge` pushes the expiry forward by another seven days. Without this,
  // a regular user was silently logged out exactly seven days after sign-in.
  session: {
    updateAge: 60 * 60 * 24,
  },

  // A01 — admin email+password login (docs/05 §2: `POST /api/auth/sign-in/email`
  // is the admin credentials path). The mobile apps stay phone-OTP-only; sign-up
  // via email still yields `role=customer` (server-managed), so it is harmless.
  // Admins are provisioned by setting role=admin (server-managed) + TOTP 2FA.
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
    maxPasswordLength: 128,
  },

  // DB-backed rate limiting (no Redis at MVP — docs 03-tech-stack.md).
  rateLimit: {
    enabled: true,
    storage: 'database',
    window: 60,
    max: 100,
    customRules: {
      '/phone-number/send-otp': { window: 600, max: 5 }, // 5 sends / 10 min
      '/phone-number/verify': { window: 600, max: 10 }, // 10 verify attempts / 10 min
    },
  },

  advanced: {
    // Secure (HTTPS-only) cookies in production; HTTP is fine in dev.
    useSecureCookies: process.env.NODE_ENV === 'production',

    // U08 — database hooks: every sign-in/sign-out lands in the append-only
    // audit_log table. Best-effort: a failed audit write is swallowed (and
    // logged) rather than breaking the auth flow. Account linking currently
    // has no dedicated hook in this Better Auth version, so attribution of
    // provider links lands via the session.create record of the following
    // sign-in instead.
    databaseHooks: {
      session: {
        create: {
          before: async (session: Session) => {
            await writeAudit('session.create', session.userId, {
              sessionId: session.id,
              expiresAt: session.expiresAt,
              userAgent: session.userAgent,
              ipAddress: session.ipAddress,
            });
          },
        },
        delete: {
          before: async (session: Session) => {
            await writeAudit('session.delete', session.userId, {
              sessionId: session.id,
            });
          },
        },
      },
    },
  },

  plugins: [
    phoneNumber({
      // First-time OTP verify auto-creates the user (customer/worker signup
      // by phone). The temp email satisfies Better Auth's required email —
      // SERVIO never sends mail, and real emails arrive later (U04 profile).
      signUpOnVerification: {
        getTempEmail: (phoneNumber) =>
          `temp-${phoneNumber.replace('+', '')}@servio.in`,
        getTempName: (phoneNumber) => phoneNumber,
      },
      sendOTP: async ({ phoneNumber: phone, code }) => {
        // Testing escape hatch: SMS_LOG_OTP=true forces terminal logging even
        // when provider credentials are present (no SMS credit is used).
        if (process.env.SMS_LOG_OTP !== 'true') {
          const twilio = {
            accountSid: process.env.TWILIO_ACCOUNT_SID ?? '',
            authToken: process.env.TWILIO_AUTH_TOKEN ?? '',
            from: process.env.TWILIO_PHONE_NUMBER ?? '',
          };
          if (twilio.accountSid && twilio.authToken && twilio.from) {
            const { sendOtpViaTwilio } = await import('../sms/twilio.js');
            await sendOtpViaTwilio(phone, code, twilio);
            return;
          }

          const msg91Key = process.env.MSG91_AUTH_KEY ?? '';
          if (msg91Key) {
            const { sendOtp } = await import('../sms/msg91.js');
            await sendOtp(phone, code, msg91Key);
            return;
          }
        }

        // No provider configured: print the OTP so login stays testable.
        console.log(`[dev-otp] ${phone}: ${code}`);
        if (process.env.NODE_ENV === 'production') {
          console.warn(
            '[dev-otp] no SMS provider configured (set TWILIO_* or MSG91_AUTH_KEY) — OTP was not sent by SMS',
          );
        }
      },
    }),
    twoFactor({
      otpOptions: {
        // Second-factor delivery (admin TOTP recovery OTP) — dev prints.
        sendOTP({ otp }) {
          console.log(`[dev-2fa-otp] ${otp}`);
        },
      },
    }),
    // Mobile apps authenticate with `Authorization: Bearer <session token>`
    // (docs/05-api-design.md §2); the bearer plugin converts that header into
    // the session cookie before the request is processed, so `getSession` and
    // our guards accept both auth styles.
    bearer(),
    // Short-lived ES256 JWTs for the Convex live layer. Mobile clients fetch
    // one from `GET /api/auth/token` (bearer session) and hand it to Convex,
    // which verifies it against `GET /api/auth/jwks` — see
    // `convex/auth.config.ts`. Issuer/audience are pinned so a token minted for
    // another environment can never be replayed against this deployment.
    jwt({
      jwks: {
        keyPairConfig: { alg: 'ES256' },
      },
      jwt: {
        issuer: process.env.BETTER_AUTH_URL ?? 'http://localhost:3000',
        audience: 'servio',
        expirationTime: '15m',
        definePayload: ({ user }) => ({
          role: (user as { role?: string }).role ?? 'customer',
          name: user.name,
        }),
      },
    }),
  ],
});

/**
 * Best-effort audit write used by the databaseHooks above.
 *
 * `databaseHooks.session.*.before` run inside the sign-in/sign-out flow; a
 * failing audit row must never take the login down with it, so errors are
 * logged and swallowed. Unknown values are JSON-serialized (falling back to
 * String()) — the raw account *password* hash is never stored because we only
 * persist session metadata, not credentials.
 */
async function writeAudit(
  action: string,
  actorId: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  try {
    const safe: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(metadata)) {
      try {
        const json = JSON.stringify(value);
        safe[key] = json === undefined ? String(value) : json;
      } catch {
        safe[key] = String(value);
      }
    }
    await db.insert(auditLog).values({
      actorId,
      action,
      metadata: safe,
    });
  } catch (err) {
    console.error(`[audit] ${action} failed:`, err);
  }
}
