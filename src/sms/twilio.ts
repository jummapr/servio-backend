/**
 * Twilio SMS sender for Better Auth phone OTPs + transactional SMS.
 *
 * Uses the Twilio Messages REST API directly via fetch (no extra SDK dep):
 *   POST https://api.twilio.com/2010-04-01/Accounts/{Sid}/Messages.json
 *
 * Env required:
 *   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER (E.164 From)
 */
export interface TwilioCreds {
  accountSid: string;
  authToken: string;
  from: string;
}

export async function sendSmsViaTwilio(
  to: string,
  body: string,
  creds: TwilioCreds,
): Promise<void> {
  const { accountSid, authToken, from } = creds;
  if (!accountSid || !authToken || !from) {
    throw new Error(
      'Twilio not configured (set TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN / TWILIO_PHONE_NUMBER)',
    );
  }
  const url = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`;
  const auth = Buffer.from(`${accountSid}:${authToken}`).toString('base64');
  const form = new URLSearchParams({ From: from, To: to, Body: body });
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    });
  } catch (err) {
    throw new Error(
      `Twilio send failed (network): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Twilio send failed: ${res.status} ${text}`.trim());
  }
}

/** OTP-specific wrapper with SERVIO copy (keeps auth.ts clean). */
export async function sendOtpViaTwilio(
  phone: string,
  code: string,
  creds: TwilioCreds,
): Promise<void> {
  await sendSmsViaTwilio(
    phone,
    `Your SERVIO verification code is ${code}. Do not share it with anyone.`,
    creds,
  );
}
