import 'reflect-metadata';
import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/guards/auth.guard';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { SessionUser } from '../auth/guards/request';
import { BookingsService } from './bookings.service';

/**
 * Public fee metadata — the app can render the ₹149 line before login.
 * Kept on its own prefix so it never shadows `/bookings/:id`.
 */
@Controller('api/v1/booking-fee')
@ApiTags('Bookings (public)')
export class BookingFeePublicController {
  constructor(private readonly bookings: BookingsService) {}

  @Get()
  @ApiOperation({
    summary: 'The mandatory booking advance (₹149 by default)',
    description:
      'Returns the booking advance in paise. The customer must pay it before creating a request; it is deducted from the final quote.',
  })
  @ApiResponse({
    status: 200,
    description: 'Fee',
    schema: {
      type: 'object',
      properties: {
        feePaisa: { type: 'integer', example: 14900 },
        currency: { type: 'string', example: 'INR' },
        refundable: { type: 'boolean', example: true },
      },
    },
  })
  fee() {
    return {
      feePaisa: this.bookings.feePaisa,
      currency: 'INR',
      refundable: true,
      note: 'Refundable if you cancel before the job starts (it is released for reuse); non-refundable once the worker has started the job. Deducted from the final quote.',
    };
  }
}

/**
 * The booking advance endpoints the mobile app uses before creating a request:
 *
 *   GET  /api/v1/bookings/status            → fee + reusable/active advance
 *   POST /api/v1/bookings/payment/online    → create order (idempotent)
 *   POST /api/v1/bookings/:id/payment/confirm → local/demo capture
 *   GET  /api/v1/bookings                   → history
 */
@Controller('api/v1/bookings')
@UseGuards(AuthGuard)
@ApiTags('Bookings (customer)')
@ApiBearerAuth()
@ApiResponse({
  status: 401,
  description: 'Not authenticated — 401',
  schema: {
    example: { error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } },
  },
})
export class BookingsController {
  constructor(private readonly bookings: BookingsService) {}

  @Get('status')
  @ApiOperation({
    summary: 'My booking advance state (call before booking)',
    description:
      'Returns the fee and the customer’s recent advances. `reusable` is a paid advance not yet attached to a request — skip payment and pass its id as `bookingPaymentId` when creating a request.',
  })
  @ApiResponse({
    status: 200,
    description: 'Status',
    schema: {
      type: 'object',
      properties: {
        feePaisa: { type: 'integer', example: 14900 },
        reusable: { nullable: true, description: 'Paid, unused booking row' },
        bookings: { type: 'array', items: { description: 'Booking rows' } },
      },
    },
  })
  status(@CurrentUser() user: SessionUser) {
    return this.bookings.status(user.id);
  }

  @Get()
  @ApiOperation({ summary: 'My booking advance history' })
  @ApiResponse({ status: 200, description: 'Bookings' })
  history(@CurrentUser() user: SessionUser) {
    return this.bookings.listForCustomer(user.id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get one of my booking advances' })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 200, description: 'Booking row' })
  @ApiResponse({ status: 404, description: 'Not found (or not yours)' })
  get(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.bookings.getForCustomer(user.id, id);
  }

  @Post('payment/online')
  @ApiOperation({
    summary: 'Create the ₹149 booking payment (idempotent)',
    description:
      'Creates a gateway order for the booking advance and returns the id the app passes as `bookingPaymentId` on `POST /api/v1/requests`. Reuses an existing pending order or a paid-but-unused advance, so a double tap never charges twice. With the local/demo provider finish with `POST /bookings/:id/payment/confirm`; with Razorpay the signed webhook captures it.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        idempotencyKey: {
          type: 'string',
          description: 'Client retry key (unique per booking attempt)',
        },
      },
      example: { idempotencyKey: 'booking-9f2c-1' },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Order created (or an existing reusable one returned)',
    schema: {
      type: 'object',
      properties: {
        bookingId: { type: 'string', format: 'uuid' },
        status: {
          type: 'string',
          enum: ['pending', 'paid', 'applied', 'settled', 'forfeited'],
        },
        gatewayOrderId: { type: 'string', nullable: true },
        razorpayOrderId: { type: 'string', nullable: true },
        amountPaisa: {
          type: 'integer',
          description: 'Amount to pay now (0 when already paid)',
        },
        feePaisa: { type: 'integer', example: 14900 },
      },
    },
  })
  @ApiResponse({
    status: 409,
    description: 'Booking fee / payments temporarily disabled by operations',
  })
  createPayment(
    @CurrentUser() user: SessionUser,
    @Body() body: { idempotencyKey?: string },
  ) {
    return this.bookings.createPayment(user.id, body?.idempotencyKey);
  }

  @Post('payment/wallet')
  @ApiOperation({
    summary: 'Pay the ₹149 booking advance from the customer wallet',
    description:
      'Debits the wallet and creates an already-`paid` advance, ready to pass as `bookingPaymentId` on `POST /api/v1/requests`. A reusable paid advance or a pending gateway order is returned instead of charging twice. 422 when the wallet balance is insufficient.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        idempotencyKey: { type: 'string', example: 'booking-wallet-1' },
      },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Paid from wallet',
    schema: {
      example: {
        bookingId: 'b3f1…',
        status: 'paid',
        gateway: 'wallet',
        amountPaisa: 0,
        feePaisa: 14900,
      },
    },
  })
  @ApiResponse({ status: 422, description: 'Insufficient wallet balance' })
  createPaymentFromWallet(
    @CurrentUser() user: SessionUser,
    @Body() body: { idempotencyKey?: string },
  ) {
    return this.bookings.createPaymentFromWallet(user.id, body?.idempotencyKey);
  }

  @Post(':id/payment/confirm')
  @ApiOperation({
    summary: 'Confirm the booking advance (local/demo provider)',
    description:
      'Marks a pending booking advance `paid`. With real Razorpay this endpoint returns 409 — the payment is captured by the signature-verified webhook.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({
    status: 200,
    description: 'Paid',
    schema: {
      example: { bookingId: 'bkg…', status: 'paid', idempotent: false },
    },
  })
  @ApiResponse({
    status: 409,
    description: 'Not pending / not the local gateway',
  })
  confirm(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.bookings.confirm(user.id, id);
  }

  @Post(':id/payment/verify')
  @ApiOperation({
    summary: 'Settle the booking advance from the Razorpay checkout result',
    description:
      'The app calls this immediately after the checkout sheet closes successfully, with `razorpayPaymentId` and `razorpaySignature` from Razorpay. The server verifies the signature and marks the advance `paid` without waiting for the webhook. Called with no body (a retry), the server reconciles the order directly with Razorpay — this recovers a payment whose result never reached us.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        razorpayPaymentId: { type: 'string', example: 'pay_TsAm7HRTxICiSn' },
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
      example: { bookingId: 'bkg…', status: 'paid', idempotent: false },
    },
  })
  @ApiResponse({
    status: 409,
    description: 'Not pending / not captured by the gateway yet',
  })
  @ApiResponse({
    status: 422,
    description: 'Invalid signature or amount mismatch',
  })
  verify(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body()
    body?: { razorpayPaymentId?: string; razorpaySignature?: string },
  ) {
    return this.bookings.confirmRazorpay(user.id, id, body);
  }
}
