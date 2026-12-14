import 'reflect-metadata';
import {
  Body,
  Controller,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiHeader,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthGuard } from '../auth/guards/auth.guard';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { SessionUser } from '../auth/guards/request';
import { PaymentsService } from './payments.service';

/**
 * P02/P03 — customer payment endpoints (docs/05 §3).
 * /api/v1/jobs/:id/payment/online | /offline-marker | /online/confirm
 */
@Controller('api/v1/jobs')
@UseGuards(AuthGuard)
@ApiTags('Payments (customer)')
@ApiBearerAuth()
@ApiResponse({
  status: 401,
  description: 'Not authenticated — 401',
  schema: {
    example: { error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } },
  },
})
export class CustomerPaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Post(':id/payment/online')
  @ApiOperation({
    summary:
      'Create the balance payment for a completed job (₹149 advance deducted)',
    description:
      'Creates (idempotently) the payment row + gateway order for a `completed` job. The mandatory ₹149 booking advance is deducted from the worker’s quote: a ₹800 quote returns a ₹651 order. When the advance fully covers the quote the payment settles immediately (`status=paid`, `amountPaisa=0`) with no checkout. Returns the gateway order id the client uses to pay (Razorpay checkout). With the local/demo provider (no RAZORPAY_* env) this returns a `razorpayOrderId` too — finish with `POST /payment/online/confirm`. Respects the `payments_enabled` feature flag (409 when off).',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        idempotencyKey: {
          type: 'string',
          description:
            'Client idempotency key — a duplicate within 24h returns the cached result',
        },
      },
      example: { idempotencyKey: 'pay-job-abc-1' },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Order created',
    schema: {
      type: 'object',
      properties: {
        paymentId: { type: 'string', format: 'uuid' },
        status: {
          type: 'string',
          enum: ['pending', 'paid', 'failed', 'refunded', 'cancelled'],
        },
        gatewayOrderId: { type: 'string' },
        razorpayOrderId: {
          type: 'string',
          description: 'Order id for the Razorpay checkout',
        },
        amountPaisa: {
          type: 'integer',
          description:
            'What the gateway charges now: quote − the ₹149 advance already paid',
        },
        amountDuePaisa: { type: 'integer' },
        jobTotalPaisa: {
          type: 'integer',
          description: 'The worker’s full agreed quote',
        },
        bookingCreditPaisa: {
          type: 'integer',
          description: 'The ₹149 advance deducted from this quote',
        },
      },
    },
  })
  @ApiResponse({
    status: 409,
    description: 'Only completed jobs can be paid / job already paid',
  })
  @ApiResponse({ status: 422, description: 'Job has no payable amount' })
  createOnline(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { idempotencyKey?: string },
  ) {
    return this.payments.createOnlinePayment(user.id, id, body?.idempotencyKey);
  }

  @Post(':id/payment/wallet')
  @ApiOperation({
    summary: 'Pay the completed job balance from the customer wallet',
    description:
      'Debits `payable.amountDuePaisa` from the customer wallet and settles the job atomically: the ₹149 advance is consumed, the worker is credited the full quote minus commission, and the job’s payment method becomes `wallet`. Idempotent once paid. 422 when the wallet balance is insufficient.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({
    status: 201,
    description: 'Paid from wallet',
    schema: {
      example: {
        paymentId: 'pay…',
        status: 'paid',
        amountPaisa: 65100,
        bookingCreditPaisa: 14900,
      },
    },
  })
  @ApiResponse({ status: 409, description: 'Job not completed / already paid' })
  @ApiResponse({ status: 422, description: 'Insufficient wallet balance' })
  payWithWallet(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.payments.payWithWallet(user.id, id);
  }

  /** For the local/demo provider: confirm the payment (auto-captured). */
  @Post(':id/payment/online/confirm')
  @ApiOperation({
    summary: 'Confirm an online payment (local/demo provider only)',
    description:
      'With the local/demo gateway (the default when RAZORPAY_* is unset) the checkout is simulated: this call marks the payment `paid`, credits the worker wallet (amount − commission) and flips `jobs.paymentMethod=online`. With real Razorpay, payment is captured by the verified webhook instead.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({
    status: 200,
    description: 'Paid',
    schema: {
      example: { paymentId: 'pay…', status: 'paid', idempotent: false },
    },
  })
  @ApiResponse({
    status: 409,
    description: 'Payment not captured / not pending',
  })
  confirmOnline(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    // S-H8: pass actorUserId so PaymentsService verifies job.customerId === currentUser
    return this.payments.capturePayment({
      jobId: id,
      gatewayPaymentId: `pay_confirm_${id.slice(0, 8)}`,
      actorUserId: user.id,
    });
  }

  @Post(':id/payment/online/verify')
  @ApiOperation({
    summary: 'Settle an online payment from the Razorpay checkout result',
    description:
      'The app calls this right after checkout succeeds, with `razorpayPaymentId` and `razorpaySignature`. The server verifies the signature and settles the payment (advance consumed, worker credited) without waiting for the webhook. Called with no body (a retry), it reconciles the order directly with Razorpay.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        razorpayPaymentId: { type: 'string' },
        razorpaySignature: {
          type: 'string',
          description: 'HMAC-SHA256 of `<order_id>|<payment_id>`',
        },
      },
      required: [],
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Paid',
    schema: {
      example: { paymentId: 'pay…', status: 'paid', idempotent: false },
    },
  })
  @ApiResponse({ status: 409, description: 'Not pending / not captured yet' })
  @ApiResponse({ status: 422, description: 'Invalid signature' })
  verifyOnline(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body()
    body?: { razorpayPaymentId?: string; razorpaySignature?: string },
  ) {
    return this.payments.confirmRazorpay(user.id, id, body);
  }

  @Post(':id/payment/offline-marker')
  @ApiOperation({
    summary: 'Mark the job paid offline (cash / direct UPI to the worker)',
    description:
      'Records the payment as `offline/paid`, snapshots the commission and stores it as **pending dues** on the worker (`worker_due` — the anti-bypass stick: they must clear it before accepting new jobs). Customer-side marker so the commission ledger stays correct even when cash changes hands. Respects the `payments_enabled` flag.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({
    status: 200,
    description: 'Marked offline',
    schema: {
      example: {
        id: 'pay…',
        status: 'paid',
        method: 'offline',
        duesPaisa: 4500,
      },
    },
  })
  @ApiResponse({
    status: 409,
    description: 'Only completed jobs can be marked offline',
  })
  markOffline(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.payments.markOffline(user.id, id);
  }
}

/** P02 — payment webhook (no auth — signature-verified). */
@Controller('api/v1/webhooks/razorpay')
@ApiTags('Webhooks')
export class PaymentWebhookController {
  constructor(private readonly payments: PaymentsService) {}

  @Post()
  @ApiOperation({
    summary: 'Razorpay payment webhook (signature-verified)',
    description:
      'Called by Razorpay when a payment or refund changes. Verifies `x-razorpay-signature` against `RAZORPAY_WEBHOOK_SECRET`, then routes by order id: booking advance → wallet top-up → job payment (worker wallet credit + commission). A `refund` entity reconciles a pending wallet withdrawal. No auth — the signature IS the auth. Returns the capture/refund result or 422 on a bad signature.',
  })
  @ApiHeader({
    name: 'x-razorpay-signature',
    required: true,
    description: 'Razorpay signature over the raw body',
  })
  @ApiResponse({
    status: 200,
    description: 'Captured',
    schema: {
      example: { paymentId: 'pay…', status: 'paid', idempotent: false },
    },
  })
  @ApiResponse({ status: 422, description: 'Invalid webhook signature' })
  async webhook(
    @Req() req: Request,
    @Headers('x-razorpay-signature') signature?: string,
  ) {
    // S-C3: use the exact raw bytes captured by express.json({verify}) in main.ts.
    // Falling back to JSON.stringify would change whitespace/order and break HMAC.
    const rawBody = (req as Request & { rawBody?: string }).rawBody;
    const raw =
      typeof rawBody === 'string' && rawBody.length > 0
        ? rawBody
        : JSON.stringify(req.body);
    return this.payments.handleWebhook(raw, signature ?? '');
  }
}
