import 'reflect-metadata';
import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/guards/auth.guard';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { SessionUser } from '../auth/guards/request';
import { PayoutsService } from './payouts.service';

/**
 * P05/P07/P06 — worker wallet, payouts, and dues clearing (docs/05 §4).
 * /api/v1/wallet, /api/v1/payouts, /api/v1/worker/dues/clear
 */
@Controller('api/v1')
@UseGuards(AuthGuard)
@ApiTags('Wallet & Payouts (worker)')
@ApiBearerAuth()
@ApiResponse({
  status: 401,
  description: 'Not authenticated — 401',
  schema: {
    example: { error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } },
  },
})
export class WorkerWalletController {
  constructor(private readonly payouts: PayoutsService) {}

  @Post('payouts')
  @ApiOperation({
    summary: 'Request a payout to my bank',
    description:
      'Requests a payout of `amountPaisa` (locks the amount in the wallet so it cannot be double-spent). Requires a saved bank account (POST /api/v1/worker/bank). Admin then approves and processes it via the admin finance endpoints. 422 when the amount exceeds the available balance.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['amountPaisa'],
      properties: {
        amountPaisa: { type: 'integer', minimum: 1, example: 20000 },
      },
      example: { amountPaisa: 20000 },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Payout requested',
    schema: {
      example: { payoutId: 'po…', status: 'requested', amountPaisa: 20000 },
    },
  })
  @ApiResponse({
    status: 422,
    description:
      'Add a verified bank account first / insufficient available balance',
  })
  requestPayout(
    @CurrentUser() user: SessionUser,
    @Body() body: { amountPaisa?: number },
  ) {
    const amount = Math.round(Number(body?.amountPaisa) || 0);
    return this.payouts.requestPayout(user.id, amount);
  }

  @Get('payouts')
  @ApiOperation({
    summary: 'My payout history',
    description:
      'Every payout request for this worker, newest first: amount, status (requested | approved | processed | failed) and timestamps.',
  })
  @ApiResponse({
    status: 200,
    description: 'Payouts',
    schema: { type: 'array', items: { description: 'Payout row' } },
  })
  listPayouts(@CurrentUser() user: SessionUser) {
    return this.payouts.listForWorker(user.id);
  }

  /** P06 — clear pending commission dues from the worker's wallet. */
  @Post('worker/dues/clear')
  @ApiOperation({
    summary: 'Clear pending commission dues (debit from wallet)',
    description:
      'Pays the pending commission dues out of the worker wallet balance (ledger `commission_cleared` debit) and zeroes `worker_due`, unblocking accept of new jobs. 409 when there are no dues or the wallet balance is insufficient.',
  })
  @ApiResponse({
    status: 200,
    description: 'Dues cleared',
    schema: { example: { clearedPaisa: 4500, duesPaisa: 0 } },
  })
  @ApiResponse({
    status: 409,
    description: 'No pending dues / insufficient wallet balance to clear dues',
  })
  clearDues(@CurrentUser() user: SessionUser) {
    return this.payouts.clearDues(user.id);
  }

  @Get('worker/dues')
  @ApiOperation({ summary: 'My pending commission dues' })
  @ApiResponse({
    status: 200,
    description: 'Dues',
    schema: {
      type: 'object',
      properties: { duesPaisa: { type: 'integer' } },
      example: { duesPaisa: 0 },
    },
  })
  dues(@CurrentUser() user: SessionUser) {
    return this.payouts.getDues(user.id);
  }
}
