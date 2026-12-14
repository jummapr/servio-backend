import 'reflect-metadata';
import {
  Body,
  Controller,
  Get,
  Inject,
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
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { SessionUser } from '../auth/guards/request';
import { CONFIG } from '../config/config.module';
import type { AppConfig } from '../config/config';
import { WalletService } from './wallet.service';
import { WalletTopupsService } from './wallet-topups.service';
import { WalletWithdrawalsService } from './wallet-withdrawals.service';

/**
 * Customer wallet: balance, ledger, top-ups and source refunds.
 *
 * The summary defaults to role-aware so the worker app keeps its existing
 * `GET /api/v1/wallet` contract (`balancePaisa`, `lockedPaisa`, `ledger`).
 * Apps may pin `?ownerType=customer|worker` explicitly: one account can be
 * both customer and worker (its role flips to `worker` at registration),
 * and top-ups / booking credits always land in the *customer* wallet — a
 * role-guessed read in the customer app then returned the empty worker
 * wallet and showed ₹0 after a successful top-up.
 */
@Controller('api/v1/wallet')
@UseGuards(AuthGuard)
@ApiTags('Wallet (customer)')
@ApiBearerAuth()
@ApiResponse({
  status: 401,
  description: 'Not authenticated — 401',
  schema: {
    example: { error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } },
  },
})
export class WalletController {
  constructor(
    private readonly wallets: WalletService,
    private readonly topups: WalletTopupsService,
    private readonly withdrawals: WalletWithdrawalsService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'My wallet (balance + recent ledger)',
    description:
      'Customer: live balance, `withdrawablePaisa` (the part that can be refunded to the original payment method) and the last 20 ledger entries. Worker: `balancePaisa`, `lockedPaisa` and the last 20 entries, unchanged.',
  })
  @ApiResponse({
    status: 200,
    description: 'Wallet + ledger',
  })
  async summary(
    @CurrentUser() user: SessionUser,
    @Query('ownerType') ownerType?: string,
  ) {
    const summary =
      ownerType === 'customer' || ownerType === 'worker'
        ? await this.wallets.walletForOwnerType(user.id, ownerType)
        : await this.wallets.walletForRole(user.id, user.role);
    return {
      ...summary,
      limits: {
        topupMinPaisa: this.config.wallet.topupMinPaisa,
        topupMaxPaisa: this.config.wallet.topupMaxPaisa,
        maxBalancePaisa: this.config.wallet.maxBalancePaisa,
        withdrawalMinPaisa: this.config.wallet.withdrawalMinPaisa,
      },
    };
  }

  @Get('transactions')
  @ApiOperation({
    summary: 'Wallet ledger (paginated, newest first)',
    description:
      'Append-only ledger entries for the caller wallet. Every entry includes the balance snapshot after it.',
  })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  @ApiResponse({ status: 200, description: 'Ledger page' })
  transactions(
    @CurrentUser() user: SessionUser,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('ownerType') requestedOwnerType?: string,
  ) {
    const ownerType =
      requestedOwnerType === 'customer' || requestedOwnerType === 'worker'
        ? requestedOwnerType
        : user.role === 'worker'
          ? 'worker'
          : 'customer';
    return this.wallets.historyPage(
      user.id,
      ownerType,
      Number.parseInt(page ?? '1', 10) || 1,
      Number.parseInt(limit ?? '20', 10) || 20,
    );
  }

  @Post('topup/order')
  @ApiOperation({
    summary: 'Create a wallet top-up order (idempotent)',
    description:
      'Creates a gateway order for `amountPaisa`. With real Razorpay, open Checkout with `razorpayOrderId` and finish with `POST /wallet/topup/:id/verify`. With the local/demo provider, finish with `POST /wallet/topup/:id/confirm`.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['amountPaisa'],
      properties: {
        amountPaisa: { type: 'integer', minimum: 1000, example: 50000 },
        idempotencyKey: { type: 'string', example: 'wallet-topup-1' },
      },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Order created or an existing one returned',
  })
  createTopup(
    @CurrentUser() user: SessionUser,
    @Body() body: { amountPaisa?: number; idempotencyKey?: string },
  ) {
    return this.topups.createTopup(
      user.id,
      Number(body?.amountPaisa ?? 0),
      body?.idempotencyKey,
    );
  }

  @Get('topup/:id')
  @ApiOperation({ summary: 'One of my top-ups (poll while confirming)' })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 200, description: 'Top-up' })
  getTopup(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.topups.getTopup(user.id, id);
  }

  @Post('topup/:id/verify')
  @ApiOperation({
    summary: 'Settle a top-up from the Razorpay checkout result',
    description:
      'Verifies `order_id|payment_id` with the key secret, or reconciles the order with Razorpay when no proof is supplied. Idempotent.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        razorpayPaymentId: { type: 'string' },
        razorpaySignature: { type: 'string' },
      },
      required: [],
    },
  })
  @ApiResponse({ status: 200, description: 'Paid' })
  @ApiResponse({ status: 409, description: 'Not captured yet' })
  @ApiResponse({ status: 422, description: 'Invalid signature/amount' })
  verifyTopup(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body()
    body?: { razorpayPaymentId?: string; razorpaySignature?: string },
  ) {
    return this.topups.verifyTopup(user.id, id, body);
  }

  @Post('topup/:id/confirm')
  @ApiOperation({
    summary: 'Confirm a local/demo top-up',
    description:
      'Local/demo provider only. Razorpay top-ups are captured by the signed webhook or verify.',
  })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 200, description: 'Paid' })
  @ApiResponse({ status: 409, description: 'Not pending / not local' })
  confirmTopup(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.topups.confirmLocal(user.id, id);
  }

  @Post('withdraw')
  @ApiOperation({
    summary: 'Refund wallet balance to the original payment method',
    description:
      'Issues one Razorpay source refund per funding lot used. Only refundable balance (top-ups and cancelled booking advances) can be withdrawn. Normal Razorpay refunds reach the bank in 5–7 working days and are unavailable for payments older than ~6 months.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['amountPaisa'],
      properties: {
        amountPaisa: { type: 'integer', minimum: 100, example: 14900 },
        idempotencyKey: { type: 'string', example: 'wallet-withdraw-1' },
      },
    },
  })
  @ApiResponse({ status: 201, description: 'Refund initiated' })
  @ApiResponse({ status: 422, description: 'Insufficient refundable balance' })
  requestWithdrawal(
    @CurrentUser() user: SessionUser,
    @Body() body: { amountPaisa?: number; idempotencyKey?: string },
  ) {
    return this.withdrawals.requestWithdrawal(
      user.id,
      Number(body?.amountPaisa ?? 0),
      body?.idempotencyKey,
    );
  }

  @Get('withdrawals/:id')
  @ApiOperation({ summary: 'One of my withdrawals (refund status)' })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 200, description: 'Withdrawal' })
  getWithdrawal(
    @CurrentUser() user: SessionUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.withdrawals.getWithdrawal(user.id, id);
  }
}
