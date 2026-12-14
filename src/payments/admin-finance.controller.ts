import 'reflect-metadata';
import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/guards/auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/guards/roles.decorator';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { SessionUser } from '../auth/guards/request';
import { PaymentsService } from './payments.service';
import { PayoutsService } from './payouts.service';
import { LedgerService } from '../wallet/ledger.service';
import { BookingsService } from '../bookings/bookings.service';
import { DrizzleService } from '../db/drizzle.service';
import { payments, payouts } from '../db/index';
import { desc, eq } from 'drizzle-orm';

/**
 * P07/P08 — admin finance APIs (docs/05 §5): transactions, payouts queue,
 * job refunds.
 */
@Controller('api/v1/admin')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
@ApiTags('Admin · Finance')
@ApiBearerAuth()
@ApiResponse({
  status: 401,
  description: 'Not authenticated — 401',
  schema: {
    example: { error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } },
  },
})
@ApiResponse({
  status: 403,
  description: 'Requires admin role — 403',
  schema: {
    example: {
      error: { code: 'FORBIDDEN', message: 'Requires one of roles: admin' },
    },
  },
})
export class AdminFinanceController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly payouts: PayoutsService,
    private readonly ledger: LedgerService,
    private readonly bookings: BookingsService,
    private readonly drizzle: DrizzleService,
  ) {}

  private db() {
    return this.drizzle.get();
  }

  /** Transaction ledger view (all payments), newest first. */
  @Get('transactions')
  @ApiOperation({
    summary: 'Transaction ledger (payments), newest first',
    description:
      'All payment rows (online + offline), newest first, optional status filter. Max 200 rows.',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['pending', 'paid', 'failed', 'refunded', 'cancelled'],
  })
  @ApiResponse({
    status: 200,
    description: 'Payments',
    schema: {
      type: 'array',
      items: {
        description:
          'Payment row (amountPaise, commissionPct, commissionPaisa, method, status, gateway ids, paidAt, …)',
      },
    },
  })
  transactions(@Query('status') status?: string) {
    const q = this.db().select().from(payments);
    if (status)
      return q
        .where(eq(payments.status, status))
        .orderBy(desc(payments.createdAt))
        .limit(200);
    return q.orderBy(desc(payments.createdAt)).limit(200);
  }

  /** Booking advances (₹149) with status filter. */
  @Get('bookings')
  @ApiOperation({
    summary: 'Booking advances (₹149), newest first',
    description:
      'Every booking-fee row: pending | paid | applied | settled | forfeited | refunded. `forfeited` means the job was cancelled after it started (non-refundable); `settled` means it was deducted from a completed job.',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: [
      'pending',
      'paid',
      'applied',
      'settled',
      'forfeited',
      'refunded',
      'credited',
      'failed',
    ],
  })
  @ApiResponse({
    status: 200,
    description: 'Booking advances',
    schema: { type: 'array', items: { description: 'Booking payment row' } },
  })
  bookingsList(@Query('status') status?: string) {
    return this.bookings.listAll(status);
  }

  /** Payout queue with status filter. */
  @Get('payouts')
  @ApiOperation({
    summary: 'Payout queue',
    description:
      'All payout requests, newest first, optional status filter (requested | approved | processed | failed). Max 200 rows.',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['requested', 'approved', 'processed', 'failed'],
  })
  @ApiResponse({
    status: 200,
    description: 'Payouts',
    schema: { type: 'array', items: { description: 'Payout row' } },
  })
  payoutsList(@Query('status') status?: string) {
    const q = this.db().select().from(payouts);
    if (status)
      return q
        .where(eq(payouts.status, status))
        .orderBy(desc(payouts.createdAt))
        .limit(200);
    return q.orderBy(desc(payouts.createdAt)).limit(200);
  }

  /** P07 — approve a requested payout. */
  @Post('payouts/:id/approve')
  @ApiOperation({
    summary: 'Approve a requested payout',
    description:
      '`requested → approved`. The worker is notified; the payout is payable. Only approved payouts can be processed.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({
    status: 200,
    description: 'Approved',
    schema: { example: { payoutId: 'po…', status: 'approved' } },
  })
  @ApiResponse({
    status: 409,
    description: 'Payout is already in another status',
  })
  approvePayout(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: SessionUser,
  ) {
    return this.payouts.approvePayout(user.id, id);
  }

  /** P07 — process an approved payout (debit wallet, pay bank). */
  @Post('payouts/:id/process')
  @ApiOperation({
    summary: 'Process an approved payout (debit + ledger)',
    description:
      '`approved → processed`: debits the worker wallet (`payout` ledger row), releases the locked amount and notifies the worker. 409 if the wallet balance is insufficient (payout flips to `failed` and the lock is released).',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({
    status: 200,
    description: 'Processed',
    schema: { example: { payoutId: 'po…', status: 'processed' } },
  })
  @ApiResponse({
    status: 409,
    description: 'Payout is X — cannot process / insufficient balance',
  })
  processPayout(@Param('id', ParseUUIDPipe) id: string) {
    return this.payouts.processPayout(id);
  }

  /** P08 — refund (full/partial) a paid job to the customer's wallet. */
  @Post('jobs/:jobId/refund')
  @ApiOperation({
    summary: 'Refund a paid job (full/partial) to the customer wallet',
    description:
      'Refunds `amountPaisa` (defaults to the full paid amount, capped at it) via the gateway (Razorpay/local) and credits the customer wallet with a `refund` ledger entry. Payment status → `refunded`. Only `paid` payments can be refunded.',
  })
  @ApiParam({ name: 'jobId', schema: { type: 'string', format: 'uuid' } })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        amountPaisa: {
          type: 'integer',
          description: 'Refund amount in paise — defaults to full amount',
        },
        reason: { type: 'string' },
      },
      example: { amountPaisa: 45000, reason: 'Customer dispute resolved' },
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Refunded',
    schema: {
      example: {
        paymentId: 'pay…',
        status: 'refunded',
        amountPaisa: 45000,
        walletCredited: 45000,
      },
    },
  })
  @ApiResponse({
    status: 409,
    description: 'Only paid payments can be refunded',
  })
  refund(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @CurrentUser() user: SessionUser,
    @Body() body: { amountPaisa?: number; reason?: string },
  ) {
    return this.payments.refund(user.id, jobId, {
      amountPaisa: body?.amountPaisa,
      reason: body?.reason,
    });
  }

  /** Ledger history for a wallet (deep-audit). */
  @Get('wallet/:walletId/ledger')
  @ApiOperation({
    summary: 'Ledger history for a wallet (deep-audit)',
    description:
      'The append-only double-entry ledger for any wallet (last 200 rows) — the canonical audit of every money movement (job credits, commission debits, dues clearing, payouts, refunds).',
  })
  @ApiParam({ name: 'walletId', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({
    status: 200,
    description: 'Ledger entries',
    schema: {
      type: 'array',
      items: {
        description:
          'Ledger row (type, direction, amountPaisa, balanceAfterPaisa, referenceId, jobId, metadata, createdAt)',
      },
    },
  })
  walletLedger(@Param('walletId', ParseUUIDPipe) walletId: string) {
    return this.ledger.history(walletId, 200);
  }
}
