import 'reflect-metadata';
import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type { AppConfig } from '../../config/config';
import { RazorpayProvider } from './razorpay.provider';

const KEY_SECRET = 'test-key-secret';

function makeProvider(overrides?: { keySecret?: string }): RazorpayProvider {
  const config = {
    razorpay: {
      keyId: 'rzp_test_key',
      keySecret: overrides?.keySecret ?? KEY_SECRET,
      webhookSecret: 'test-webhook-secret',
    },
  } as unknown as AppConfig;
  return new RazorpayProvider(config);
}

function sign(orderId: string, paymentId: string, secret = KEY_SECRET): string {
  return createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
}

describe('RazorpayProvider.verifyPaymentSignature', () => {
  const orderId = 'order_TsAkX0UcZ82z3Q';
  const paymentId = 'pay_TsAm7HRTxICiSn';

  it('accepts the signature Razorpay returns on checkout success', () => {
    const provider = makeProvider();
    expect(
      provider.verifyPaymentSignature({
        gatewayOrderId: orderId,
        gatewayPaymentId: paymentId,
        signature: sign(orderId, paymentId),
      }),
    ).toBe(true);
  });

  it('rejects a signature for a different order or payment', () => {
    const provider = makeProvider();
    expect(
      provider.verifyPaymentSignature({
        gatewayOrderId: orderId,
        gatewayPaymentId: paymentId,
        signature: sign('order_other', paymentId),
      }),
    ).toBe(false);
    expect(
      provider.verifyPaymentSignature({
        gatewayOrderId: orderId,
        gatewayPaymentId: paymentId,
        signature: sign(orderId, 'pay_other'),
      }),
    ).toBe(false);
  });

  it('rejects a signature made with a different secret', () => {
    const provider = makeProvider();
    expect(
      provider.verifyPaymentSignature({
        gatewayOrderId: orderId,
        gatewayPaymentId: paymentId,
        signature: sign(orderId, paymentId, 'wrong-secret'),
      }),
    ).toBe(false);
  });

  it('rejects when the key secret is not configured', () => {
    const provider = makeProvider({ keySecret: '' });
    expect(
      provider.verifyPaymentSignature({
        gatewayOrderId: orderId,
        gatewayPaymentId: paymentId,
        signature: sign(orderId, paymentId),
      }),
    ).toBe(false);
  });

  it('rejects empty inputs', () => {
    const provider = makeProvider();
    expect(
      provider.verifyPaymentSignature({
        gatewayOrderId: '',
        gatewayPaymentId: paymentId,
        signature: sign(orderId, paymentId),
      }),
    ).toBe(false);
    expect(
      provider.verifyPaymentSignature({
        gatewayOrderId: orderId,
        gatewayPaymentId: paymentId,
        signature: '',
      }),
    ).toBe(false);
  });
});

describe('RazorpayProvider.fetchCapturedPayment', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns the captured payment for an order', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          items: [
            { id: 'pay_failed', status: 'failed', amount: 14900 },
            { id: 'pay_ok', status: 'captured', amount: 14900, captured: true },
          ],
        }),
    } as Response);

    const provider = makeProvider();
    await expect(provider.fetchCapturedPayment('order_x')).resolves.toEqual({
      gatewayPaymentId: 'pay_ok',
      amountPaisa: 14900,
    });
  });

  it('returns null when the order has no captured payment', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          items: [{ id: 'pay_auth', status: 'authorized', amount: 14900 }],
        }),
    } as Response);

    const provider = makeProvider();
    await expect(provider.fetchCapturedPayment('order_x')).resolves.toBeNull();
  });

  it('returns null when Razorpay does not know the order', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status: 404,
      text: () => Promise.resolve('not found'),
    } as Response);

    const provider = makeProvider();
    await expect(provider.fetchCapturedPayment('order_x')).resolves.toBeNull();
  });
});
