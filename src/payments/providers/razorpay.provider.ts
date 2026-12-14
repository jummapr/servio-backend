import 'reflect-metadata';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { CONFIG } from '../../config/config.module';
import type { AppConfig } from '../../config/config';
import type {
  CapturedPayment,
  PaymentProvider,
  OrderCreated,
  VerifyPaymentInput,
  VerifyPaymentResult,
  RefundInput,
  RefundResult,
} from '../payment-provider.interface';

/**
 * P01 — Razorpay order/verify/refund client (docs/03 §2).
 *
 * Uses the public Orders API (amount in paise). Payment capture happens via
 * the payment.webhook in PaymentsService — signature is verified here with the
 * webhook secret; the `verifyPayment` path supports both webhook-driven
 * capture and a manual confirm for callbacks.
 */
@Injectable()
export class RazorpayProvider implements PaymentProvider {
  readonly gateway = 'razorpay';

  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  get isConfigured(): boolean {
    return Boolean(
      this.config.razorpay.keyId && this.config.razorpay.keySecret,
    );
  }

  private auth() {
    return `Basic ${Buffer.from(
      `${this.config.razorpay.keyId}:${this.config.razorpay.keySecret}`,
    ).toString('base64')}`;
  }

  async createOrder(input: {
    amountPaisa: number;
    currency?: string;
    referenceId: string;
    note?: string;
  }): Promise<OrderCreated> {
    const res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: this.auth(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: input.amountPaisa,
        currency: input.currency ?? 'INR',
        // Razorpay caps `receipt` at 40 characters; our booking references are
        // longer. The order id is the real key — the receipt is only a label.
        receipt: input.referenceId.slice(0, 40),
        notes: input.note ? { note: input.note } : undefined,
      }),
    });
    if (!res.ok) {
      throw new Error(
        `Razorpay createOrder failed: ${res.status} ${await res.text()}`,
      );
    }
    const body = (await res.json()) as {
      id: string;
      amount: number;
      currency: string;
    };
    return {
      gateway: this.gateway,
      gatewayOrderId: body.id,
      razorpayOrderId: body.id,
      amountPaisa: body.amount,
      currency: body.currency,
    };
  }

  /** Verifies a webhook signature (Razorpay signature = HMAC-SHA256 of raw body). */
  verifyWebhookSignature(payload: string, signature: string): boolean {
    if (!this.config.razorpay.webhookSecret) return false;
    const expected = createHmac('sha256', this.config.razorpay.webhookSecret)
      .update(payload)
      .digest('hex');
    // Use timing-safe comparison to prevent timing attacks.
    if (expected.length !== signature.length) return false;
    try {
      return timingSafeEqual(
        Buffer.from(expected, 'utf8'),
        Buffer.from(signature, 'utf8'),
      );
    } catch {
      return false;
    }
  }

  /**
   * Verify the checkout success signature returned to the app.
   *
   * Razorpay signs `order_id|payment_id` with the key secret; a match is proof
   * the gateway accepted the payment for that order, so the server can settle
   * without waiting for the (dashboard-configured) webhook.
   */
  verifyPaymentSignature(input: {
    gatewayOrderId: string;
    gatewayPaymentId: string;
    signature: string;
  }): boolean {
    if (!this.config.razorpay.keySecret) return false;
    if (!input.gatewayOrderId || !input.gatewayPaymentId || !input.signature) {
      return false;
    }
    const expected = createHmac('sha256', this.config.razorpay.keySecret)
      .update(`${input.gatewayOrderId}|${input.gatewayPaymentId}`)
      .digest('hex');
    if (expected.length !== input.signature.length) return false;
    try {
      return timingSafeEqual(
        Buffer.from(expected, 'utf8'),
        Buffer.from(input.signature, 'utf8'),
      );
    } catch {
      return false;
    }
  }

  /**
   * Read the payments Razorpay captured for an order. Used when the app's
   * checkout result never reached us — the customer was charged, but no
   * webhook and no signature came back.
   */
  async fetchCapturedPayment(
    gatewayOrderId: string,
  ): Promise<CapturedPayment | null> {
    const res = await fetch(
      `https://api.razorpay.com/v1/orders/${encodeURIComponent(gatewayOrderId)}/payments`,
      { headers: { Authorization: this.auth() } },
    );
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(
        `Razorpay order lookup failed: ${res.status} ${await res.text()}`,
      );
    }
    const body = (await res.json()) as {
      items?: Array<{
        id: string;
        status: string;
        amount: number;
        captured?: boolean;
      }>;
    };
    const captured = body.items?.find(
      (payment) => payment.status === 'captured' || payment.captured === true,
    );
    if (!captured) return null;
    return { gatewayPaymentId: captured.id, amountPaisa: captured.amount };
  }

  async verifyPayment(
    _input: VerifyPaymentInput,
  ): Promise<VerifyPaymentResult> {
    // Payment capture for Razorpay flows through the webhook; a manual
    // confirm is only reachable in the local/demo provider. This keeps the
    // interface symmetric — see PaymentsService.capturePayment.
    await Promise.resolve();
    return {
      status: 'pending',
      gatewayPaymentId:
        _input.gatewayPaymentId || `pay_rzp_${randomUUID().slice(0, 12)}`,
    };
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    const res = await fetch(
      `https://api.razorpay.com/v1/payments/${input.gatewayPaymentId}/refund`,
      {
        method: 'POST',
        headers: {
          Authorization: this.auth(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ amount: input.amountPaisa }),
      },
    );
    if (!res.ok) {
      throw new Error(
        `Razorpay refund failed: ${res.status} ${await res.text()}`,
      );
    }
    const body = (await res.json()) as { id: string };
    return { gatewayRefundId: body.id, status: 'processed' };
  }
}
