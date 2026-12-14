/**
 * MSG91 transactional SMS sender for Better Auth phone OTPs.
 *
 * Only loaded when MSG91_AUTH_KEY is configured (dynamic import from the
 * auth sendOTP hook) — keeps OTP delivery decoupled from the auth core.
 */
export async function sendOtp(
  phone: string,
  code: string,
  authKey: string,
): Promise<void> {
  const params = new URLSearchParams({
    authkey: authKey,
    mobile: phone,
    message: `Your SERVIO verification code is ${code}. Do not share it with anyone.`,
    otp: code,
    template_id: '', // TODO: your MSG91 OTP template id
  });
  const res = await fetch('https://control.msg91.com/api/v5/otp', {
    method: 'POST',
    body: params,
  });
  if (!res.ok) {
    throw new Error(`MSG91 send failed: ${res.status} ${await res.text()}`);
  }
}
