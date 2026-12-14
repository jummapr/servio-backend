import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  PaymentProvider,
  OrderCreated,
  VerifyPaymentInput,
  VerifyPaymentResult,
  RefundInput,
  RefundResult,
} from '../payment-provider.interface';

/**
 * P01 — the demo/local payment provider.
 *
 * Used when Razorpay credentials aren't configured: `createOrder` returns a
 * fake order and `verifyPayment` immediately marks it paid. This keeps the
 * entire online payment → commission → wallet lifecycle demoable end-to-end
 * on a fresh install. Swap in `RazorpayProvider` by setting RAZORPAY_* keys.
 */
@Injectable()
export class LocalPaymentProvider implements PaymentProvider {
  readonly gateway = 'local';

  async createOrder(input: {
    amountPaisa: number;
    currency?: string;
    referenceId: string;
    note?: string;
  }): Promise<OrderCreated> {
    void input;
    return Promise.resolve({
      gateway: this.gateway,
      gatewayOrderId: `local_${input.referenceId}`,
      razorpayOrderId: `order_local_${randomUUID().slice(0, 12)}`,
      amountPaisa: input.amountPaisa,
      currency: input.currency ?? 'INR',
    });
  }

  async verifyPayment(input: VerifyPaymentInput): Promise<VerifyPaymentResult> {
    void input;
    return Promise.resolve({
      status: 'paid',
      gatewayPaymentId:
        input.gatewayPaymentId || `pay_local_${randomUUID().slice(0, 12)}`,
    });
  }

  async refund(_input: RefundInput): Promise<RefundResult> {
    void _input;
    return Promise.resolve({
      gatewayRefundId: `ref_local_${randomUUID().slice(0, 12)}`,
      status: 'processed',
    });
  }
}
