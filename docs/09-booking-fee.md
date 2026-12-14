# Booking advance (₹149) — backend + mobile contract

The customer must **pay ₹149 before a request is created**. The advance is not a
platform fee: it is held as a credit towards the final quote. The worker is
still paid the full agreed price.

```
Customer pays ₹149 advance
        ↓
Creates the request (advance is "applied")
        ↓
Worker quotes ₹800
        ↓
Customer sees: ₹800 − ₹149 = ₹651 due
        ↓
Customer pays ₹651 (or cash to the worker)
        ↓
Worker is settled on ₹800 − commission
```

## Money rules

| Event | Result |
|---|---|
| Customer pays the advance | `booking_payments.status = paid` |
| Customer creates a request with it | `status = applied`, locked to that request |
| Worker quotes ₹800 | `GET /api/v1/jobs/:id` → `payable.amountDuePaisa = 65100` |
| Customer completes payment | `status = settled`; worker credited on the full ₹800 − commission |
| Customer cancels while matching / before the job starts | `status = credited` — **₹149 moves into the customer wallet** (reuse it or refund it to source) |
| Customer cancels after the job started (start OTP verified) | `status = forfeited` — **₹149 is not refunded** |
| Request expires with no worker | `status = credited` — the advance moves into the wallet |
| Quote rejected, request re-broadcast | stays `applied` (the customer is still booking) |
| Admin cancels after the job started | `forfeited` (terminal; disputes stay `applied`) |
| Admin refunds a completed job | final payment refunded first, then the advance (if needed) |

If the quote is **below ₹149** (e.g. ₹100), the amount due is ₹0 and the extra
₹49 is credited to the customer's wallet automatically.

## Statuses

| Status | Meaning |
|---|---|
| `pending` | Gateway order created, not paid |
| `paid` | Money received, not attached to a request |
| `applied` | Held as the advance for a `searching`/accepted request |
| `settled` | Consumed by a completed job |
| `forfeited` | Job cancelled after it started — non-refundable |
| `refunded` | Refunded to the original payment method (admin or wallet withdrawal) |
| `credited` | Cancelled before start — the advance moved into the customer wallet |
| `failed` | Reserved for gateway failures |

## API

### Public fee metadata

```http
GET /api/v1/booking-fee
```

```json
{ "feePaisa": 14900, "currency": "INR", "refundable": true }
```

### 1. Check what the customer already has

```http
GET /api/v1/bookings/status
Authorization: Bearer <token>
```

```json
{
  "feePaisa": 14900,
  "reusable": null,
  "bookings": []
}
```

- `reusable` is a `paid` advance that is **not yet attached** to a request. If
  it is non-null, skip payment and send its `id` as `bookingPaymentId`.
- If `reusable` is `null`, create an order.

### 2. Create the payment

```http
POST /api/v1/bookings/payment/online
Authorization: Bearer <token>
Content-Type: application/json

{ "idempotencyKey": "booking-<uuid>" }
```

```json
{
  "bookingId": "b3f1…",
  "paymentId": "b3f1…",
  "status": "pending",
  "gateway": "razorpay",
  "gatewayOrderId": "order_MbX…",
  "razorpayOrderId": "order_MbX…",
  "amountPaisa": 14900,
  "feePaisa": 14900,
  "requestId": null
}
```

- `amountPaisa` is what to charge **now**. It is `0` when the returned booking
  is already `paid`.
- Idempotent: a repeated call with the same key, or any existing pending/paid
  unused advance, returns the same booking instead of charging twice.
- Local/demo provider (no `RAZORPAY_*`): call step 3.
- Razorpay: open checkout with `razorpayOrderId`; the signed webhook
  `POST /api/v1/webhooks/razorpay` marks it paid.

### 3. Or pay the advance from the wallet

```http
POST /api/v1/bookings/payment/wallet
Authorization: Bearer <token>
Content-Type: application/json

{ "idempotencyKey": "booking-wallet-1" }
```

Returns an already-`paid` booking (`gateway: "wallet"`, `amountPaisa: 0`) to
pass as `bookingPaymentId`. A reusable paid advance is returned instead of
charging again; `422` when the wallet balance is short. See
[`10-wallet.md`](./10-wallet.md).

### 4. Confirm (local/demo only)

```http
POST /api/v1/bookings/<bookingId>/payment/confirm
Authorization: Bearer <token>
```

```json
{ "bookingId": "b3f1…", "status": "paid", "idempotent": false }
```

Razorpay bookings return `409` here — the webhook is authoritative.

### 5. Create the request — the advance is now mandatory

```http
POST /api/v1/requests
Authorization: Bearer <token>
Content-Type: application/json

{
  "serviceId": "9f2c…",
  "bookingPaymentId": "b3f1…",
  "title": "Bathroom tap leaking",
  "lat": 12.9716,
  "lng": 77.5946
}
```

Missing `bookingPaymentId` (while `booking_fee_enabled` is on) returns:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "A paid booking advance of ₹149.00 is required to book",
    "details": [
      {
        "field": "bookingPaymentId",
        "message": "pay the booking advance first (POST /api/v1/bookings/payment/online)"
      }
    ]
  }
}
```

The claim happens in the same transaction as the request insert — the advance
can never be attached to two requests.

### 6. Read the quote deduction

```http
GET /api/v1/jobs/<jobId>
```

```json
{
  "quotePaisa": 80000,
  "booking": { "id": "b3f1…", "status": "applied", "amountPaisa": 14900 },
  "payable": {
    "jobTotalPaisa": 80000,
    "bookingCreditPaisa": 14900,
    "amountDuePaisa": 65100,
    "excessBookingPaisa": 0
  }
}
```

Use `payable.amountDuePaisa` for the "Pay now" button. Do not recompute the
advance in the app.

### 7. Pay the balance (after completion)

```http
POST /api/v1/jobs/<jobId>/payment/online
Authorization: Bearer <token>
```

```json
{
  "paymentId": "pay…",
  "status": "pending",
  "razorpayOrderId": "order_MbX…",
  "amountPaisa": 65100,
  "amountDuePaisa": 65100,
  "jobTotalPaisa": 80000,
  "bookingCreditPaisa": 14900
}
```

Charge `amountPaisa` (₹651), not ₹800. When the quote is fully covered by the
advance, this call settles immediately and returns `status: "paid"` with
`amountPaisa: 0` — no checkout.

Offline (cash): `POST /api/v1/jobs/<id>/payment/offline-marker` records the
customer's cash payment of ₹651 to the worker; the platform credits the
worker's share of the ₹149 (minus commission) to their wallet.

## Mobile flow (React Native)

```ts
// 1. On the booking screen
const { feePaisa, reusable } = await api.get('/api/v1/bookings/status');

// 2. Make sure an advance exists
let bookingId = reusable?.id;
if (!bookingId) {
  const order = await api.post('/api/v1/bookings/payment/online', {
    idempotencyKey: uuid(),
  });
  if (order.status !== 'paid') {
    // Razorpay checkout
    await razorpay.open({ order_id: order.razorpayOrderId });
    // webhook marks it paid; poll status/order id until paid
    // (local/demo provider:)
    // await api.post(`/api/v1/bookings/${order.bookingId}/payment/confirm`);
  }
  bookingId = order.bookingId;
}

// 3. Create the request only with the paid advance
await api.post('/api/v1/requests', {
  serviceId,
  bookingPaymentId: bookingId,
  title,
  addressId,
});

// 4. On the job screen, show the deduction from the server
const job = await api.get(`/api/v1/jobs/${jobId}`);
const due = job.payable?.amountDuePaisa ?? job.quotePaisa;
```

Poll `GET /api/v1/bookings/:id` after Razorpay checkout (or react to the live
Convex notification `booking_fee_paid`) until `status === 'paid'`.

## Cancellation UX

Show this before the confirmation dialog:

> The ₹149 booking advance goes into your wallet if you cancel before the job
> starts. Once the worker has started the job, it is non-refundable.

`PATCH /api/v1/requests/:id` (while matching) and `POST /api/v1/jobs/:id/cancel`
(before the start OTP is verified) credit the wallet and return:

```json
{
  "id": "req…",
  "status": "cancelled",
  "bookingReleased": false,
  "bookingCredited": true,
  "bookingCreditedPaisa": 14900,
  "bookingForfeited": false,
  "bookingFeePaisa": 14900
}
```

Cancelling after the job started is not available to the customer — only ops
can cancel (`cancelled_after_start`), and that path forfeits the advance.

If the request simply expires (no worker accepted), the response/notification
tells the customer the advance was **released** and can be reused.

## Admin

```http
GET /api/v1/admin/bookings?status=settled
GET /api/v1/admin/bookings?status=forfeited
```

Every advance is visible with its `requestId`, `jobId`, gateway ids, and
`refundedPaisa`. The refund endpoint (`POST /api/v1/admin/jobs/:id/refund`)
splits the refund across the final payment and the advance automatically.

## Operations

- Config: `BOOKING_FEE_PAISA` (default `14900`). The amount is snapshotted on
  each booking, so changing it never re-prices existing rows.
- Kill switch: set the `booking_fee_enabled` feature flag to `false` via
  `POST /api/v1/admin/flags/booking_fee_enabled`. Requests no longer require
  an advance while it is off; advances already paid stay valid.
- Apply the migration: `npm run db:migrate` (migration `0015` adds
  `booking_payments` and the `payments.booking_*` columns).
- Webhook: the existing `/api/v1/webhooks/razorpay` route now routes by
  `order_id` — booking advances and job payments are both handled, signature
  verified first.
