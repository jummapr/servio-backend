import 'reflect-metadata';
import { Injectable, Logger } from '@nestjs/common';

/**
 * RT04 — SMS fallback for critical events (request_new, job OTP, expiry).
 *
 * SMS delivery is disabled for now: the would-be message is logged to the
 * terminal instead of sent (same pattern as the OTP dev-print). Wire
 * Twilio/MSG91 below before going live.
 */
@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);

  async send(input: {
    phoneNumber: string;
    template: string;
    params: Record<string, string | number>;
  }) {
    const { phoneNumber, template, params } = input;
    const message = render(template, params);
    if (process.env.NODE_ENV === 'production') {
      this.logger.warn(
        `sms skipped (no provider) template=${template} to=${phoneNumber}`,
      );
      return;
    }
    this.logger.log(`[dev-sms] ${phoneNumber || '(no-phone)'}: ${message}`);
  }
}

const TEMPLATES: Record<string, string> = {
  request_new: 'New SERVIO request near you — open the app to respond.',
  job_otp: 'Your SERVIO OTP for job {jobRef} is {otp}. Valid 5 min.',
  request_expired:
    'Your SERVIO request {jobRef} expired — try again with a wider radius.',
  worker_accepted: 'A worker accepted your SERVIO request {jobRef}.',
};

function render(
  template: string,
  params: Record<string, string | number>,
): string {
  const t = TEMPLATES[template] ?? template;
  return t.replace(/\{(\w+)\}/g, (_, k: string) => String(params[k] ?? ''));
}
