# Online payments with Razorpay (recommended) or Cashfree

Each cafe can turn on **one** online gateway at a time in **Settings → Payments**. UPI-to-own-account and
cash keep working either way.

## Razorpay

1. Razorpay Dashboard → Account & Settings → **API Keys** → generate. Use `rzp_test_…` keys first.
2. CafeOS → Settings → Payments → Razorpay: paste **Key ID** and **Key Secret** → Save. CafeOS tests the
   keys with Razorpay before storing them; the secret is encrypted on the server and never shown again.
3. Webhook (recommended): Razorpay → Webhooks → Add: URL `https://<your-app>/api/payments/razorpay/<shop-slug>`,
   events `payment.authorized`, `payment.captured`, `payment.failed`, `order.paid`, `refund.processed`,
   `refund.failed`; set a webhook secret and paste the same secret in CafeOS.
4. Turn Razorpay on. Customers see **Pay online** on their order.

Trust model (same as Cashfree): the amount comes from the order in the database, never the browser. The
Razorpay Checkout success callback only makes the page re-check; an order is marked paid only after the
server fetches the payment from Razorpay (or a signed webhook arrives) and the amount matches. Authorized
payments are captured by the server. Refunds go from the Orders board through the Razorpay refund API and
are re-checked by the payments cron.

The database part is migration `20261221000100_razorpay_gateway` (in `update-razorpay-openwa.sql` for
SQL Editor installs). Optional `RAZORPAY_TEST_API_URL` points test keys at a local stub.

---

# Online payments with Cashfree

Each business connects **its own Cashfree account**. Customers pay on Cashfree's hosted page and the money
settles straight into that business's bank account. CafeOS never holds customer money and has no platform-level
Cashfree account.

Status: built and tested against a local Cashfree stand-in (same REST shapes and webhook signing as Cashfree's
official `cashfree-pg` SDK 6.x, API version `2026-01-01`). **It has not yet been run against Cashfree's real
sandbox**: the development sandbox cannot reach cashfree.com. Do the sandbox checklist below before taking real money.

## What the business does

1. Cashfree Merchant Dashboard → Payment Gateway → Developers → API Keys. Copy the **Test** App ID and Secret Key.
2. CafeOS → Settings → Payments → *Online payments · Cashfree*: choose **Test (sandbox)**, paste both, press
   **Save and test keys**. CafeOS checks the keys with Cashfree before saving anything.
3. Press **Turn on online payments**. QR customers now see **Pay ₹… online** on their order page.
4. After Cashfree activates the account (KYC), repeat with the **Live (production)** keys.

No webhook setup is needed in the Cashfree dashboard: every Cashfree order carries
`notify_url = {APP_URL}/api/payments/cashfree/{tenant-slug}`.

## Flow

```
customer "Pay"   → server action startOnlinePayment (order id + secret order key, rate limited)
                 → start_gateway_payment(): attempt priced from orders.total_minor (browser sends no amount)
                 → Cashfree POST /orders (idempotency key = our order id) → payment_session_id
                 → Cashfree checkout (official JS SDK, redirectTarget _self)
Cashfree         → webhook (signature checked with the business's secret) ─┐
customer returns → order page (?paid=1) ─────────────────────────────────┤→ server GETs /orders/{id} + /payments
cron every 10 min (/api/cron/payments) ──────────────────────────────────┘→ apply_gateway_result()
```

`apply_gateway_result` is the only way a Cashfree payment becomes `captured`:

- the source must be `provider_fetch` or `webhook`; the DB refuses anything else, and a CHECK refuses a captured
  Cashfree payment with any other `verification_source`
- the amount and currency Cashfree reports must equal the attempt's amount, else the payment becomes
  `authorized` / `amount_mismatch`, the order stays unpaid and staff see a warning
- only a `SUCCESS` payment counts. `order_status = PAID` with no successful payment record stays pending.
  `EXPIRED`/`TERMINATED` closes the attempt.
- money arriving for an order already paid (e.g. cash) or cancelled is still recorded as captured and flagged
  `payment.needs_refund`. Staff see "Paid twice" on the Orders board.
- it is idempotent: repeated webhooks, refreshes and cron runs change nothing

A webhook body is never trusted. After the signature check
(`base64(HMAC-SHA256(x-webhook-timestamp + rawBody, secret))`, constant-time) it is stored in `payment_webhooks`
(deduplicated by the SHA-256 of the body), and only the order id inside it is used. The status is then fetched
from Cashfree.

## Refunds

Orders board → online payment → **Refund** (needs `payments.refund`, so owners and managers by default, not cashiers).
`request_gateway_refund` checks permission and branch access and is idempotent per request key. The
`refunds_guard` trigger makes sure refunds never add up to more than the payment. The server then calls Cashfree
`POST /orders/{id}/refunds` with `refund_id = rf_<refund uuid>`. `set_refund_result` records SUCCESS / PENDING /
CANCELLED, and the refund webhook or the cron finishes pending ones. A full refund of a completed or cancelled order
moves the order to `refunded`.

## Secrets

| Item | Stored | Visible to |
|---|---|---|
| App ID | `payment_settings.cashfree_app_id` (tenant DB) | Staff of that business |
| Secret Key | `private.integration_secrets` `cashfree.client_secret`, AES-256-GCM with `SECRETS_ENCRYPTION_KEY`, AAD bound to tenant + name | Server only. The UI shows the last 4 characters |
| Checkout session id | `payments.checkout_session` until capture | The customer holding the order link |

Staff cannot mark keys as tested: only the server's `set_cashfree_credentials` sets `cashfree_verified_at`, and the
database refuses `cashfree_enabled = true` without it. Saving or removing keys is audited.

## Content Security Policy

Only customer order pages (`/order/…`) allow `https://sdk.cashfree.com` (script) and `https://*.cashfree.com`
(connect, frame, form-action). Staff and platform pages keep the strict policy.

## Sandbox checklist (before going live)

1. Set a business to Test mode with real Cashfree **sandbox** keys; *Save and test keys* should succeed, and wrong
   keys should be refused.
2. Place a QR order, pay with Cashfree's sandbox UPI/card test details, and check that the order turns *Paid* and is
   confirmed. On Payments: `verification_source` is `webhook` or `provider_fetch`.
3. Check the webhook in the Cashfree dashboard's webhook logs shows HTTP 200.
4. Fail or abandon a payment and check that the order stays unpaid and the customer can retry.
5. Refund part of the payment, then the rest; check the refund statuses.
6. If anything differs from this document (status names, signature header names), fix
   `src/domain/payments/cashfree.ts` before Live.

## Limits

- QR orders only. POS bills are still paid at the counter.
- One Cashfree account per business (no per-branch accounts).
- Settlement reconciliation (`payment_reconciliation`) is not filled from Cashfree yet.
- If a business switches between Test and Live, open attempts from the other mode are left for Cashfree to expire.
  Refunds of payments made in the other mode must be done in the Cashfree dashboard.
