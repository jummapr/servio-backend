# Customer wallet — backend + mobile contract

The wallet is a **balance for SERVIO bookings**, not a stored-value instrument
or PPI. Money enters it from:

1. a booking advance cancelled before the work starts;
2. a real Razorpay top-up (card/UPI/netbanking).

It can be spent on the ₹149 booking advance and on the final job bill. Unused
balance can be refunded to the **original payment method** through Razorpay.
Razorpay only does source refunds; a normal refund reaches the bank in 5–7
working days and is unavailable for payments older than about six months.

All amounts are integer paise (₹149 = `14900`).

## Money model

The append-only ledger (`ledger_entries`) is still the only thing that changes a
wallet balance. The wallet adds two structures on top:

### Funding lots (`wallet_fundings`)

Every credit that can be refunded to source gets a lot tied to the captured
gateway payment:

| source | meaning | refundable? |
|---|---|---|
| `booking_refund` | a gateway-paid booking advance cancelled before start | yes |
| `topup` | a Razorpay/local wallet top-up | yes |
| `booking_excess` | quote below the advance; the difference returned to wallet | no (the advance was already accounted for) |

`remaining = amount_paisa − consumed_paisa − refunded_paisa`.

Admin refunds credit the wallet after they have already refunded the gateway,
so they create no lot. That balance is usable but not refundable again.

### Spends (`wallet_spends` + `wallet_spend_fundings`)

A wallet payment consumes lots FIFO and records which lots paid for it. If the
booking is later cancelled before start, the spend is reversed and those exact
lots are restored — the money becomes refundable again.

### Withdrawals (`wallet_withdrawals` + `wallet_withdrawal_refunds`)

A withdrawal reserves the refundable remainder of lots, debits the wallet, and
issues one Razorpay refund per funding payment. A failed refund puts that
portion back in the wallet and releases the lot. `wallet_withdrawal_refunds`
keeps each gateway refund id so the refund webhook can reconcile a
`refund.processed` / `refund.failed` event.

### Booking status

`booking_payments` gains `credited_at` and the status **`credited`**. It is
terminal: the advance is no longer reusable (`paid`); it is in the wallet.

## Ledger types

| type | direction | meaning |
|---|---|---|
| `booking_credit` | credit | cancelled advance moved to wallet |
| `booking_payment` | debit | advance paid from wallet |
| `job_payment` | debit | final bill paid from wallet |
| `wallet_topup` | credit | money added |
| `wallet_withdrawal` | debit | refund to original payment method |
| `refund` | credit | reversal/refund/excess |
| `adjustment` | credit/debit | operational correction |

## API

All routes require `Authorization: Bearer <session token>`.

### Summary

```http
GET /api/v1/wallet
```

Customer:

```json
{
  "ownerType": "customer",
  "balancePaisa": 35100,
  "lockedPaisa": 0,
  "withdrawablePaisa": 35100,
  "currency": "INR",
  "ledger": [
    {
      "id": 8,
      "type": "booking_payment",
      "direction": "debit",
      "amountPaisa": 14900,
      "balanceAfterPaisa": 35100,
      "referenceId": "…",
      "jobId": null,
      "metadata": {},
      "createdAt": "2026-11-03T08:10:21.490Z"
    }
  ]
}
```

Worker (unchanged shape plus `ownerType`): `balancePaisa`, `lockedPaisa`,
`ledger`.

A customer with no wallet gets zeroes, not a 404.

### Ledger

```http
GET /api/v1/wallet/transactions?page=1&limit=20
```

```json
{
  "data": [],
  "pagination": { "page": 1, "limit": 20, "total": 6, "totalPages": 1, "hasNext": false }
}
```

### Top-up

```http
POST /api/v1/wallet/topup/order
{ "amountPaisa": 50000, "idempotencyKey": "wallet-topup-1" }
```

Returns the gateway order:

```json
{
  "topupId": "…",
  "status": "pending",
  "gateway": "razorpay",
  "gatewayOrderId": "order_…",
  "razorpayOrderId": "order_…",
  "amountPaisa": 50000
}
```

Finish with:

```http
POST /api/v1/wallet/topup/:id/verify
{ "razorpayPaymentId": "pay_…", "razorpaySignature": "…" }
```

The server verifies `order_id|payment_id` and credits the wallet + creates the
funding lot. With no proof (a retry after the app was killed), it reconciles the
order directly with Razorpay. The local/demo gateway uses
`POST /api/v1/wallet/topup/:id/confirm`. `GET /api/v1/wallet/topup/:id` polls
one top-up.

Limits come from `WALLET_TOPUP_MIN_PAISA`, `WALLET_TOPUP_MAX_PAISA` and
`WALLET_MAX_BALANCE_PAISA`.

### Refund to source

```http
POST /api/v1/wallet/withdraw
{ "amountPaisa": 14900, "idempotencyKey": "wallet-withdraw-1" }
```

```json
{
  "withdrawalId": "…",
  "status": "processed",
  "amountPaisa": 14900,
  "balancePaisa": 35100,
  "withdrawablePaisa": 35100,
  "gatewayRefundIds": ["rfnd_…"],
  "failureReason": null
}
```

`status` is `processing`, `processed` or `failed`. A failed refund returns the
failed portion to the wallet. `GET /api/v1/wallet/withdrawals/:id` returns the
same view. The minimum is `WALLET_WITHDRAWAL_MIN_PAISA`.

Only lots with a captured `gateway_payment_id` are refundable. A request above
`withdrawablePaisa` returns `422`.

### Book the advance from the wallet

```http
POST /api/v1/bookings/payment/wallet
{ "idempotencyKey": "booking-wallet-1" }
```

Returns an already-`paid` booking (`gateway: "wallet"`, `amountPaisa: 0`) to
pass as `bookingPaymentId` on `POST /api/v1/requests`. A reusable `paid`
advance is returned instead of charging again. A pending gateway checkout is
never silently replaced; the caller must finish or abandon it first.

### Pay the final bill from the wallet

```http
POST /api/v1/jobs/:id/payment/wallet
```

Debits `payable.amountDuePaisa` and settles the job atomically: the advance is
consumed, the worker is credited the full quote − commission, and
`jobs.paymentMethod` becomes `wallet`. Idempotent once paid; `422` when the
wallet is short.

## Cancellation behaviour

| event | result |
|---|---|
| cancel while matching / accepted / before start | `booking_payments.status = credited`, wallet credited |
| request expires with no worker | wallet credited (`no_match`) |
| quote window closes with no approved quote | wallet credited (`quote_timeout`) |
| cancel after the start OTP | not available to the customer; admin cancellation forfeits |
| cancel a wallet-funded advance | the spend is reversed and the original lots are restored |

The cancel response now includes:

```json
{
  "bookingForfeited": false,
  "bookingReleased": false,
  "bookingCredited": true,
  "bookingCreditedPaisa": 14900,
  "bookingFeePaisa": 14900
}
```

## Webhooks

`POST /api/v1/webhooks/razorpay` is still signature-verified first. It routes by
`order_id` in this order:

1. booking advance (`booking_payments`)
2. wallet top-up (`wallet_topups`)
3. job payment (`payments`)

Refund events (`payload.refund.entity`) call the withdrawal reconciler. A
`refund.failed` event credits the failed portion back to the wallet, releases
the lot reservation, and marks the withdrawal failed.

## Feature flag

`wallet_enabled` (default ON, like every unknown flag) gates top-ups and
withdrawals. `payments_enabled` still gates the money paths.

## Mobile flow

1. Home header reads `GET /api/v1/wallet`; the pill opens `/wallet`.
2. Booking review offers `Pay online` and `Wallet` when the balance covers the
   advance; the wallet path calls `/bookings/payment/wallet`.
3. Cancelling before start credits the wallet; the request/job screens say so.
4. Job completion offers `Wallet` beside online/cash; the wallet path calls
   `/jobs/:id/payment/wallet`.
5. Wallet screen: balance, refundable split, paginated ledger, add money,
   refund to source.
6. The live notification feed (`notifications.list` in Convex) invalidates the
   wallet root, so a balance change reaches every signed-in device.
