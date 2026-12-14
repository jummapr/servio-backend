import 'reflect-metadata';

/**
 * P01 — the payment-gateway abstraction.
 *
 * Implementations: `RazorpayProvider` (real gateway when RAZORPAY_* creds are
 * set) and `LocalPaymentProvider` (demo — records the payment as paid
 * immediately so the full online→commission→wallet flow works without a
 * live Razorpay account). The PaymentsService only talks to this interface.
 */
export interface CreateOrderInput {
  amountPaisa: number;
  currency?: string; // default INR
  referenceId: string; // our payment row id (unique per job)
  note?: string;
}

export interface OrderCreated {
  gateway: string;
  gatewayOrderId: string;
  razorpayOrderId?: string; // client-facing order id to open the checkout
  amountPaisa: number;
  currency: string;
}

export interface VerifyPaymentInput {
  gatewayOrderId: string;
  gatewayPaymentId: string;
  /** Gateway signature (Razorpay). Ignored by the local provider. */
  signature?: string;
  /** For the demo provider: mark paid immediately when true. */
  _demoAutoCapture?: boolean;
}

export interface VerifyPaymentResult {
  status: 'paid' | 'pending' | 'failed';
  gatewayPaymentId: string;
}

export interface RefundInput {
  gatewayPaymentId: string;
  amountPaisa: number;
  referenceId: string;
}

export interface RefundResult {
  gatewayRefundId: string;
  status: 'processed' | 'pending';
}

/** A payment the gateway has already captured for one of our orders. */
export interface CapturedPayment {
  gatewayPaymentId: string;
  amountPaisa: number;
}

/** The interface every wallet/commission flow depends on. */
export interface PaymentProvider {
  readonly gateway: string;
  createOrder(input: CreateOrderInput): Promise<OrderCreated>;
  verifyPayment(input: VerifyPaymentInput): Promise<VerifyPaymentResult>;
  refund(input: RefundInput): Promise<RefundResult>;
  /**
   * Verify the signature the checkout returns on success
   * (`order_id|payment_id`, HMAC-SHA256 with the key secret). Only real
   * gateways can do this — the demo provider leaves it undefined.
   */
  verifyPaymentSignature?(input: {
    gatewayOrderId: string;
    gatewayPaymentId: string;
    signature: string;
  }): boolean;
  /**
   * Ask the gateway whether an order has been paid. This is the fallback when
   * the client's checkout result is lost (app killed after paying) and the
   * webhook has not landed yet.
   */
  fetchCapturedPayment?(
    gatewayOrderId: string,
  ): Promise<CapturedPayment | null>;
}

/** DI token for the active PaymentProvider binding. */
export const PAYMENT_PROVIDER = Symbol.for('SERVIO_PAYMENT_PROVIDER');
