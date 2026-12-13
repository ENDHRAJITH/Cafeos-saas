# Roadmap and status

Status words:

- **Done** means implemented and verified by tests or a build.
- **Schema** means tables, rules and RLS exist and are tested, but there is no UI or API yet.
- **Not started** means nothing exists yet.

A feature is never marked done because a screen exists.

## Phase 1: foundation (this delivery)

| Area | Status | Notes |
|---|---|---|
| Next.js 16 + Tailwind v4 + design system | Done | Shadcn-style components written by hand (registry blocked in build env) |
| Control-plane schema + RLS | Done | SQL suite: slugs, leasing, subscriptions, support cap, audit, secrets |
| Tenant schema (73 tables) + RLS + triggers | Done (schema) | SQL suite: isolation, roles, state machine, inventory, ledgers, refunds, suspension, outbox, audit |
| Tenant registration (public) | Done | Validation, slug check, rate limits, honeypot |
| Platform console: tenants, approve/reject/suspend/reactivate/retry | Done | Every action audited |
| Platform console: plans, data planes, audit log | Done | |
| Provisioning engine (resumable, leased, backoff) | Done | Unit-tested with an in-memory store |
| Starter provisioning (shared pool) | Implemented | Needs a live Supabase pool for an end-to-end run |
| Supabase Management / Vercel adapters | Implemented, **not run against live APIs** | Built from the public API reference. Verify with real tokens before selling Professional/Enterprise |
| Tenant auth: login, reset, invite → set password | Done | Needs email templates configured (DEPLOYMENT.md) |
| Tenant overview + business settings | Done | Overview stats are real order counts (0 until orders exist) |
| Encrypted secret store | Done | |
| Cron worker, health endpoint | Done | |

### Not done in Phase 1 (carried forward)

- MFA enrolment and enforcement for platform users.
- Support-access grant UI. The table and the 24-hour cap exist.
- Applying data-plane auth email templates and redirect URLs automatically for dedicated projects.
- Migration rollout tool across all data planes.
- Secrets key rotation job.
- Custom domain verification flow. The table exists; the UI does not.
- Content-Security-Policy with nonces.
- E2E tests against a live Supabase (the current SQL tests use a Postgres stub of `auth`).

## Phase 2: menu, branches, tables, staff

Verified with unit tests, the SQL suite, a production build and a browser run against a local
Supabase-compatible stack (Postgres 16, GoTrue, PostgREST, a mail catcher). Supabase Storage was not part of
that stack.

| Area | Status | Notes |
|---|---|---|
| Categories (one nesting level), products, sizes, sold-out toggle | Done | Prices in paise, validated server-side |
| Add-on groups and options, attaching groups to products | Done | min ≤ max enforced |
| Availability schedules (days, times, dates, branch) | Done | Stored only: enforcement happens when ordering ships (Phase 3) |
| Per-branch price, listing and stock overrides | Done | Saving the standard values deletes the override row |
| Product photos in Storage (`menu-media`) | Implemented, **not run against Storage** | File type sniffed from bytes, 5 MB cap, tenant-prefixed paths, storage RLS from Phase 1 |
| Branches, business hours, service charge, kitchen stations | Done | Hours may pass midnight; a new branch gets its settings row automatically |
| Tax rates (GST split into CGST/SGST) | Done | One default |
| Tables, bulk add, QR generate / rotate / download / print sheet | Done | Takeaway and counter QR per branch |
| QR landing page `/order/<slug>/<token>` | Done (placeholder) | Resolves only active codes; says ordering is coming soon |
| Staff invites (new and existing auth users), resend, suspend | Done | Invite → set password → active, tested through email |
| Roles and permission editor | Done | Custom roles need the `advanced_permissions` plan feature; only owners edit permissions |
| Branch assignment | Done | Restricted admins can only assign branches they hold |
| POS PIN (set by manager or by self) | Done | scrypt hash, never readable; PIN *use* arrives with POS (Phase 5) |
| Plan limits (branches, products, tables, staff) | Done | Enforced by DB triggers (`PL001`) |

## Phase 3: customer QR ordering

Verified with unit tests, the SQL suite, a production build and a phone-sized browser run against the local
stack: order placed from a table QR → staff confirm → accept → preparing → ready → complete, with the customer's
status page following each step; cancellation with a reason; clearing the table.

| Area | Status | Notes |
|---|---|---|
| Customer menu at `/order/<slug>/<qr-token>` | Done | Server-rendered with the service role; customers have no database access. Search, veg filter, sizes, extras, cooking notes |
| Branch prices, sold-out, availability windows, business hours | Done | Enforced when the menu is built **and** again at checkout, in the branch's time zone |
| Cart and checkout | Done | Cart stores identifiers only. Server re-prices with `priceOrder`; the browser total is only compared, never stored |
| Idempotent order creation | Done | `create_qr_order` (service role only), one transaction; retries with the same key return the first order |
| Table sessions | Done | First order opens a session and marks the table occupied; staff clear the table when its orders are finished |
| Customer phone capture and WhatsApp consent | Done | Phone optional; 10-digit Indian numbers become +91; only ticked consents are recorded, with the wording shown |
| Customer order tracking page | Done | Needs the order id **and** the secret checkout key; refreshes every 10 s |
| Staff orders board | Done | Confirm (pay later), accept, preparing, ready, complete, cancel with reason; refreshes every 15 s |
| Rate limiting | Done | 20 orders / 10 min per IP and 60 / 10 min per QR code (in-memory per instance in dedicated mode) |
| Payment | Superseded by Phase 4 | Phase 3 shipped pay-at-counter only; Phase 4 adds direct UPI and staff-recorded payments |

### Not done in Phase 3 (carried forward)

- Online payment: covered by Phase 4 (direct UPI, staff-verified). A payment gateway is still not integrated.
- Kitchen display: kitchen staff have no `orders.view`, so they see confirmed orders only once the KDS ships (Phase 5).
- Push / sound alerts for new orders; the board polls every 15 s instead of using Realtime.
- Coupons and loyalty at checkout (Phase 7).
- Staff-side "move or merge table" for sessions.

## Phase 4: payments (direct UPI now, gateway later)

The owner chose to start without a payment gateway: customers pay straight to the cafe's own UPI ID and staff
confirm each payment. Nothing is charged by CafeOS and no provider account is needed. **This is not automatic
payment verification**: a direct UPI payment cannot be confirmed by software without a gateway or bank API.

Verified with unit tests, the SQL suite (UPI settings RLS, claims, capture, rejection, audit, no direct writes),
a production build and a browser run: owner sets the UPI ID → customer orders → "Open UPI app" link and QR with
the exact amount → "I've paid" with a reference → staff "Payment received" → order paid and sent to the kitchen;
a second order rejected as "Not received", the customer asked to pay again, then paid in cash.

| Area | Status | Notes |
|---|---|---|
| Payment settings page (`/settings/payments`) | Done | UPI ID + payee name, `settings.manage` only, audited; test QR for ₹1 |
| Customer "Pay by UPI" | Done | `upi://pay` deep link + QR with the server-computed order total; shown only for unpaid / failed orders |
| "I've paid" claim | Done | `claim_upi_payment` (service role only), needs the order's secret key, rate limited; one open claim per order; **never marks an order paid** |
| Staff "Payment received" / "Not received" | Done | `record_order_payment` / `reject_upi_claim`; `payments.record_manual` + branch access; audited |
| Record cash / UPI / card at the table | Done | Same RPC; a paid `pending_payment` order is confirmed and goes to the kitchen |
| Pay later after a rejected claim | Done | "Confirm · pay later" works for `unpaid` and `failed` orders, not while a claim is open |
| Payment gateway | **Done: Cashfree, one account per business** | See [PAYMENTS.md](PAYMENTS.md). Stub-tested; not yet run against the real Cashfree sandbox |
| Refunds | Done for Cashfree payments | Cash refunds are still handled at the counter |

### Not done in Phase 4 (carried forward)

- Gateway integration: done later with Cashfree (see PAYMENTS.md). Settlement reconciliation is still open.
- Some UPI apps limit or refuse fixed-amount payments to **personal** UPI IDs; cafes should use a business
  (merchant) UPI ID. This is a UPI network rule, not something the app can change.
- Partial / split payments and tips (Phase 5 POS).
- Day-close cash reconciliation (Phase 5).

## Phase 5: POS + kitchen display

Verified with unit tests, the SQL suite, a production build and a browser run against the local stack: a cashier
bills 2 × chai + a sandwich as takeaway, splits ₹100 cash (₹500 handed over, ₹400 change shown) + ₹192.50 UPI,
prints the receipt (CGST/SGST lines, both payments); a dine-in pay-later bill on T01; the owner's kitchen screen
moves the ticket Accept → Cooking → Ready, the customer display shows it as ready, "Picked up" completes it; the day
is closed with an opening float and a cash count (shortage shown). The cashier sees no Day close or Payments pages
and no kitchen buttons.

| Area | Status | Notes |
|---|---|---|
| POS billing (`/pos`) | Done | Item grid with search and categories, sizes/extras sheet, dine-in (table) / takeaway / counter, customer + note |
| Server-side POS pricing | Done | Same catalogue and `priceCart` as QR orders; the screen sends identifiers only; `create_pos_order` is service-role only and re-authorizes the cashier |
| Payments at the counter | Done | Cash / UPI / card, split up to 4 ways, must equal the total exactly; cash change calculator |
| Pay later from the POS | Done | Order goes to the kitchen unpaid; paid later from the Orders board |
| Printable receipt | Done | 80 mm layout, GSTIN, CGST/SGST split from the tax rate's components, payments, receipt footer |
| Kitchen display (`/kitchen`) | Done | New / Cooking / Ready columns, station filter, minutes since confirmed (amber 10, red 20), optional chime, no prices |
| Customer "ready" display (`/display`) | Done | Order numbers only, for a TV at the counter |
| Day close (`/day-close`) | Done | Totals computed by the database; opening float + counted cash; difference stored; one close per branch per day; cannot be edited; audited; new `pos.close_day` permission (admin, manager) |
| Live updates | **Polling** | KDS and display refresh every 5 s; Supabase Realtime is not wired yet |

### Not done in Phase 5 (carried forward)

- Supabase Realtime subscriptions for the KDS (polling works but costs more requests).
- POS PIN switching between cashiers on a shared terminal (PINs can be set since Phase 2; using them is not built).
- Manual discounts at the POS (`discounts.apply`) and coupons (Phase 7).
- Refunds and voiding paid bills; payments recorded after a day is closed still count towards that day's orders.
- Item-level kitchen status (bump single items); tickets move as a whole.
- Thermal printer integration (ESC/POS); receipts print through the browser.
- "Table delivery" mode. (Order-ready WhatsApp messages: done in Phase 6.)
- Offline billing.

## Phase 6: WhatsApp order updates (free / open source)

Decision: start with free options instead of Meta's paid WhatsApp Cloud API. Two modes, chosen per business on
`/settings/whatsapp` (`integrations.manage`):

- **Click-to-send**: a WhatsApp button on each order on the Orders board opens `wa.me` with the message filled in;
  staff press send from the cafe phone. No gateway, no cost, no ban risk.
- **Automatic (self-hosted gateway)**: messages are sent by the business's own
  [Evolution API](https://github.com/EvolutionAPI/evolution-api) server (Apache-2.0), linked to a WhatsApp number by
  QR code. **Not an official Meta API**: WhatsApp can restrict or ban numbers used this way; the settings page says so.
  Setup guide: [WHATSAPP.md](WHATSAPP.md).

Verified with unit tests, the SQL suite (224 checks), a production build and a browser run against the local stack:
- **Real Evolution API v2.3.8** container: the API key is saved encrypted (the page shows only `••••3c1c`, the key is
  not in the HTML), the instance is created on Connect. The sandbox cannot reach WhatsApp's servers, so no real QR
  code was produced and **no real WhatsApp message was sent** in testing; the app shows "The gateway is starting…".
- **A stub gateway with the same API**: QR + pairing code shown, status switches to Connected after the "scan", a
  test message is sent; a POS bill where the cashier ticked consent gets "confirmed" and, after the kitchen marks it
  ready, "ready" messages; a bill without consent is logged as skipped ("Customer didn't agree"); a wrong API key
  marks the message failed and the connection as "error" while the order is unaffected; a 3-hour-old backlog event is
  dropped, not sent; in click-to-send mode only consenting customers get a `wa.me` button. Cashiers have no WhatsApp
  page or nav item.

| Area | Status | Notes |
|---|---|---|
| WhatsApp settings page | Done | Mode, gateway URL, instance, API key (write-only, encrypted), per-update on/off and editable texts with `{name} {order} {business} {link}` |
| Encrypted tenant secrets | Done | `private.integration_secrets` in the tenant data plane, AES-256-GCM with AAD `tenant:<id>:<name>`, service-role RPCs only |
| Connect by QR / status / disconnect / test message | Done | Against the Evolution API v2 contract; QR refreshes by pressing Connect, the page polls for the scan every 5 s for 2 min |
| Automatic sending | Done (stub-verified) | Outbox → `queue_order_notification` (consent + settings + dedupe in SQL) → worker → `sendText`; retries with backoff, max 5 attempts; permanent errors not retried; > 2 h old dropped |
| Worker triggers | Done | `after()` kick on every staff order change + `/api/cron/notifications` (daily in `vercel.json`; every minute via an external scheduler) |
| Click-to-send `wa.me` buttons | Done | Orders board, consenting customers only, message matches the order's state |
| POS consent | Done | "Customer agreed to get WhatsApp updates" checkbox, recorded in `customer_consents` (source `pos`, who and wording) |
| Message log | Done | Last 20 messages with masked phone numbers and the reason for skipped/failed ones |
| Real WhatsApp delivery | **Not verified** | Needs a running Evolution server with internet access and a phone to scan the QR |
| Official WhatsApp Cloud API | **Not started** | Table `whatsapp_templates` and provider value `whatsapp_cloud` exist; needs a Meta Business account, number ID and token per tenant |

### Not done in Phase 6 (carried forward)

- Delivery / read receipts (Evolution webhooks → `notification_webhooks`), so the log shows "sent" not "delivered".
- Customers can't opt out by replying STOP yet; staff can't withdraw consent from a screen (Phase 7 CRM).
- QR checkout consent works since Phase 3; consent for phone orders and other channels comes with the CRM.
- Marketing / bulk messages: intentionally not supported on the unofficial gateway.
- WhatsApp button on the kitchen screen (it is on the Orders board only).
- Vercel Hobby plans allow only daily crons: on Hobby, messages go out through the `after()` kick, and an external
  scheduler (or a Pro plan) is needed to retry failed messages every minute.
- Secret key rotation (re-encrypt with a new `SECRETS_KEY_VERSION`) is not automated.

## Phase 7: offers, coupons, loyalty points, customers (CRM)

Customers are tracked by mobile number. Every QR or POS order with a number is linked to one customer record per
business; visits, spend and points build up from completed, paid orders.

- **Offers** (`/offers`, `loyalty.manage`) apply by themselves: e.g. "Tea time ₹10 off on ₹50+", happy hour by day and
  time window, first-order offers, QR-only or POS-only, per branch.
- **Coupon codes** (`CHAI20`) are typed by the customer at QR checkout or by the cashier at the POS. Percent or flat,
  max discount, minimum bill, start/end dates, days, time window (can pass midnight), total and per-customer limits.
  One offer or code per bill: a typed code replaces the automatic offer; otherwise the biggest offer wins.
- **Loyalty points** (`/settings/loyalty`): points per ₹100, value of a point, minimum to use, maximum share of a bill.
  Earned when an order is completed **and** paid; used at the POS after the cashier looks up the mobile number.
  QR customers see points earned on their order page but can't spend points online, so typing someone else's number
  can't spend their points.
- **Customers** (`/customers`, `customers.view`): search by mobile number (any part, with or without +91/spaces) or
  name, sort by last order / visits / spend; detail page with points balance, full points history, order history with
  receipt links, offers used, WhatsApp consent, notes (`customers.manage`) and manual add/remove of points with a
  reason (`loyalty.manage`, audited).

The database decides every discount: `quote_promotions` (shown to the customer/cashier) and again `apply_promotions`
inside the order transaction, with the coupon row locked. A deferred trigger refuses any order whose discount is not
exactly coupon + points. Cancel returns used points and frees the coupon use; refund takes earned points back.

Verified with unit tests (112), the SQL suite (260 checks) and a browser run against the local stack: owner saved
loyalty rules and created a code and an automatic offer (duplicate code refused); QR customer saw the offer, a wrong
code was refused, `CHAI20` took ₹16 off a ₹80 cart and the DB stored the same amounts; after payment + completion the
customer earned 3 points and saw them on the order page; owner searched the customer by the last 8 digits, removing
999 points was refused, +100 bonus and a note were saved; cashier looked up the number at the POS, saw 103 points,
applied `CHAI20` (capped at ₹50) and 103 points on a ₹360 bill, receipt shows both; cashier has no Offers/Loyalty
pages and no adjust/note forms. 0 browser errors.

| Area | Status | Notes |
|---|---|---|
| Offers & coupons page | Done | Create/edit/switch off/delete (delete only if never used); generated `AUTO-…` codes for offers |
| QR checkout offers + code | Done | Debounced server quote, offer list, code box with reasons ("min ₹300", "already used"…), rate-limited |
| POS phone lookup, code, points | Done | Customer card (visits, spend, points), "Use N points" capped by the rules |
| Loyalty rules page | Done | With a worked example |
| Earn / reverse points | Done | DB trigger on completed+paid / cancelled / refunded; idempotent ledger keys |
| Customers list + detail | Done | Search, stats, orders, points history, notes, manual points |
| Receipts / order page | Done | Offer/coupon and points rows; points earned shown to QR customers |
| Points expiry, tiers, referral, birthday points | **Not started** | Tables `membership_tiers`, ledger kinds `expire/referral/birthday` exist |
| Manual cashier discounts (`discounts.apply`) | **Not started** | |
| Reservations, feedback | **Not started** | Tables exist |

### Not done in Phase 7 (carried forward)

- Points expiry, membership tiers, referral and birthday rewards.
- Customers can't use points on QR orders (by design for now; needs OTP verification of the number).
- Edit customer profile (name/email/birthday), merge duplicates, delete/anonymise on request, CSV export.
- Withdraw WhatsApp consent from the customer page; marketing campaigns to customers.
- Offers on specific items/categories ("buy 1 get 1") — current offers work on the bill subtotal.
- Reservations and feedback screens.

## Phase 8: inventory, recipes, suppliers, purchasing, expenses + menu photos

**Menu photos (Cloudinary).** Product and category photos upload to Cloudinary when `CLOUDINARY_URL` is set
(server-signed uploads, the secret never reaches the browser); without it they stay in Supabase Storage as before.
Files are checked by their bytes (JPEG/PNG/WebP, ≤ 5 MB) and stored under `cafeos/<tenant id>/<area>/<uuid>`;
removing or replacing a photo only deletes files under the business's own folder. Cloudinary serves resized
versions (thumb / card / banner / full, auto format and quality).

**Customer QR menu.** Category picture tiles, sticky category pills that follow the scroll, a "Bestsellers" strip
(featured items), a photo banner per category with item counts, Swiggy-style item rows with the photo and an Add
button on it, and a big photo in the item sheet. Items/categories without a photo get a letter placeholder.

**Inventory** (`/inventory`, `inventory.view` / `inventory.manage`), per branch:
- Ingredients with stock unit, minimum stock, reorder quantity, usual supplier, cost, perishable flag. The stock
  unit can't change once stock has moved.
- Stock levels with value, low-stock filter and "below zero" warnings; stock history (the movement ledger).
- Stock count (lists every ingredient; the counted number becomes the balance), wastage/damage/expiry (can't be more
  than what's on hand), corrections (+/−). All posted in one DB transaction with a ledger row per line.
- Settings: when orders take ingredients off (`inventory_deduction_stage`) and whether stock may go below zero
  (default yes, so billing never stops because a delivery wasn't entered).

**Recipes & food cost** (`/inventory/recipes`, `recipes.manage`): ingredients per menu item (or per size) in any
compatible unit (g/kg, ml/l, pc/dz) with wastage %, versioned (old versions kept). The list shows food cost, cost %
and margin from the last purchase prices; a `*` marks recipes where an ingredient has no price yet. Orders deduct
by the current recipe (already tested in earlier phases).

**Suppliers & purchasing** (`/purchases`): suppliers (contact, GST no., payment terms, bought/owed totals,
WhatsApp link); purchase orders with lines, tax %, totals computed in the database, numbers `PO-0001`; draft →
send for approval → approve (`purchases.approve`, managers can't) → receive (partial or full, batch, expiry) →
closed/cancelled with reason. "Fill in everything that is low on stock" pre-fills a PO from low items. Goods receipts (`GRN-0001`) can also
be entered without a PO. Receiving converts to the stock unit, records batches and cost per stock unit, updates the
ingredient's last cost and adds stock. Printable PO and "send to supplier on WhatsApp" (click-to-send).

**Expenses** (`/expenses`, `expenses.view` / `expenses.manage`): month view, categories (add your own), amount,
tax, payee, reference, paid/unpaid, payment method, totals by category, and the month's stock deliveries from
purchasing shown alongside. Deleting is a soft delete.

Staff can't write inventory/purchasing tables directly any more: stock adjustments, recipes, purchase orders and
goods receipts go only through `post_stock_adjustment`, `save_recipe`, `save_purchase_order`,
`set_purchase_order_status` and `receive_goods`, which re-check the permission and branch access.

Verified with unit tests (127), the SQL suite (300 checks, 40 new for Phase 8) and a browser run on the local stack
with a **local stub** of the Cloudinary API that checks the request signature: a text file renamed `.png` was
refused; the product and category photos were uploaded with valid signatures and saved as `cld:` paths; owner added
a supplier and 3 ingredients, counted stock, recorded 0.5 l milk wastage (999 l refused), saved a Masala Chai recipe
(150 ml milk + 10 g tea → ₹7.50 food cost, 18.8%), created a PO from low stock (`PO-0001`, ₹2,000), sent it,
approved it, received it (milk 3 − 0.5 + 20 = 22.5 l), received goods without a PO, and added an expense (the page
shows ₹2,225 of stock deliveries this month). Cashier has no Inventory/Purchasing/Expenses menu and those URLs
redirect with "denied". QR menu renders the new layout; 0 browser errors.

| Area | Status | Notes |
|---|---|---|
| Cloudinary photos (products, categories) | Done, **not live-tested** | Signature, upload, delete tested against a local stub only; real `res.cloudinary.com` images couldn't load in the test sandbox |
| QR menu category UI | Done | Tiles, sticky pills with scroll-spy, bestsellers, banners, photo rows |
| Ingredients, stock levels, history | Done | Per branch |
| Stock count / wastage / correction | Done | DB function, ledger rows |
| Recipes + food cost | Done | Versioned, unit conversion |
| Suppliers, purchase orders, receiving | Done | Approval, partial receipts, batches, expiry |
| Expenses | Done | Categories, month view |
| Supplier invoices & payments (owed → paid) | **Not started** | Tables `purchase_invoices`, `supplier_payments` exist; the suppliers page "Owed" column reads `supplier_balances` (invoices − payments), so it stays empty until this is built |
| Stock transfers between branches | **Not started** | Table `stock_transfers` exists |
| FIFO batch consumption, expiry alerts | **Not started** | Batches are recorded; sales deduct from the total |
| Photos on POS tiles | **Not started** | |

### Not done in Phase 8 (carried forward)

- Supplier invoices and payments, stock transfers, FIFO/expiry alerts, low-stock WhatsApp alerts.
- ~~Plan features are not enforced per module~~ (done in Phase 9).
- Cloudinary has not been run against a real Cloudinary account; no demo photos are seeded.

## Phase 9: reports, billing, plan features, platform analytics

**Plan features are enforced in the database.** `app.has_permission` now also needs the plan feature behind the
permission (`app.permission_feature`): `pos.*` → pos, `inventory.*` → inventory, `recipes.manage` → recipes,
suppliers/purchases → suppliers, `expenses.*` → expenses, customers/feedback → crm, `loyalty.manage` → loyalty,
`notifications.*` → whatsapp, `reports.*` → basic_reports. Owners are not exempt. Orders, kitchen tickets and the
menu are never switched off. Coupons/points (loyalty), WhatsApp order updates (whatsapp) and QR ordering
(qr_ordering) are checked inside their functions too. The app mirrors the same map (`permissionFeature`): nav items
hide, pages redirect to the overview with "isn't included in your plan", and actions refuse with the same message.

**Reports (`/reports`).** One `public.report()` function (sales, items, hours, staff, profit), computed from
orders, payments, the stock ledger and expenses, in the branch's time zone; ranges up to one year; branch filter
limited to the staff member's branches.
- Sales: totals, cancelled, average bill, customers, by day / source / order type / payment method / branch.
- Items: top sellers, categories, variants, revenue share.
- Peak hours: orders by hour, day × hour heatmap.
- Staff: POS bills by biller, payments by who recorded them, QR orders.
- Profit (`reports.financial`): net sales, food cost from recipes, wastage, expenses by category, with warnings when
  stock deductions or wastage have no ingredient price.
- Sales is on every plan with `basic_reports`; the others need `advanced_reports`.
- CSV download for each report (formula-safe cells). The overview shows a real "Last 7 days" chart.

**Platform billing (control plane).**
- `platform_settings`: seller name/address/GSTIN, invoice prefix, tax %, due days, payment instructions.
- Daily billing run (`/api/cron/billing`, also "Run billing now" in the console): trial ends → active + invoice;
  period end → renew + invoice (or cancel); unpaid past due → `past_due` with grace days from the plan + email;
  grace over → subscription `suspended` ("Limited"), the business's data plane goes read-only + email. Paid plans
  only get invoices (price 0 = no invoice). Invoice numbers `PREFIX-YYYYMM-NNNN`, one invoice per period.
- Console: Billing page (MRR, due, overdue, trials ending, limited businesses), invoice page (print, record a
  manual payment with method + reference, void with reason), billing settings, change plan on a business. All
  billing actions need super_admin or billing and are audited. The platform overview shows MRR, overdue
  invoices, sign-ups and orders this month.
- Business side: **Plan & billing** page (`settings.manage`): plan, status, trial/period dates, usage vs limits,
  what the plan includes, invoices with a printable view.
- Usage snapshots (orders this month, staff, branches, products, WhatsApp messages sent) are captured daily.
- Email: `email_outbox` (deduped) sent through Resend (`RESEND_API_KEY`, `EMAIL_FROM`): invoice issued, payment
  received, payment overdue, service limited. Without the key, emails are marked skipped, never faked.

### Not done in Phase 9 (carried forward)

- No payment gateway for subscriptions: payments are recorded manually by platform billing staff.
- The platform billing UI was not browser-tested (the e2e stack runs in dedicated mode without a control plane);
  the billing logic is covered by the SQL suite.
- Resend has not been run against a real account (api.resend.com is not reachable from the test environment);
  the adapter is unit-tested with a mocked API.
- Monthly order limits and storage are measured (orders only) but not enforced; `storage_bytes` is not measured.
- POS and QR checkout still show the coupon box on plans without loyalty (the code is refused with a clear message).
- Plan changes are made by platform staff; there is no self-serve upgrade/downgrade.

## Phase 10: AI assistant, hardening, scale (done, except tier migration)

**AI assistant** (`/t/<slug>/assistant`)
- Built on Claude through the Messages API with a manual tool loop. Model `claude-opus-5-5`,
  adaptive thinking, streaming. Refusal fallback is on (`fallbacks: "default"`).
- 5 read-only tools: reports, orders, low stock, menu, customers. Each tool runs under the
  staff member's own RLS session and is re-checked against their permissions and branches.
  Tool input is validated with zod.
- Phones are masked and money is converted to rupees before reaching the model. The business
  switch is off by default.
- Rate limits are 20 questions/hour per person and 200/day per business. Usage is logged
  (no question text).
- Managed Agents was considered. It was not used because the tools must run inside this app
  under the staff member's session.
- **Not live-tested against the real Claude API**: this environment cannot reach
  api.anthropic.com. It was tested against a local stub that checks every request field.

**Hardening**
- Platform MFA (TOTP), enforced in the database: every control-plane read needs `aal2`.
- Support access with owner consent, time limits, read-only diagnostics and both audit logs.
- Content-Security-Policy and COOP headers.
- Secret key rotation: `SECRETS_PREVIOUS_KEYS` plus the daily `/api/cron/maintenance` re-encrypt.
- Fixed: a platform-mode prerender error in the tenant cache (`Date.now()` → `performance.now()`).
- Browser tests were run against a real local control plane (GoTrue + PostgREST): MFA
  enrol/verify, the support flow, CSP (0 violations) and key rotation.

**Load test** (`npm run load-test`, one 4-core container that also ran Postgres, GoTrue and
PostgREST; production build)

| Target | Concurrency | Throughput | p50 | p99 | Errors |
|---|---|---|---|---|---|
| QR menu page | 20 | 41 req/s | 468 ms | 946 ms | 0 / 825 |
| Health + landing | 20 | 468 req/s | 42 ms | 74 ms | 0 / 4688 |

This is a lower bound. On Vercel, functions scale out and Supabase runs on its own hardware.
Repeat the test against staging before a big launch.

**UI/UX**
- Grouped sidebar (Today / Insights & growth / Stock & costs / Setup / Settings) and a mobile
  slide-in drawer for the cafe workspace and the platform console.
- Sticky header with the user's initials, a split-screen sign-in, and an Overview page with
  quick actions, a setup progress bar and a pending-support banner.
- Redesigned assistant on/off screen and compact stat cards on phones.

**Not done**
- Pool rebalancing and moving a tenant between tiers (shared → dedicated DB → dedicated
  deployment). Today a tier change means a new provisioning job plus a manual data copy
  (DEPLOYMENT.md §6, backups/restore). A safe move needs a write freeze, `pg_dump` of the
  tenant's rows, restore, verification and a resolver switch. Next phase.
- MFA for tenant staff (owners included); an in-app platform MFA reset.
- CSP nonces (`'unsafe-inline'` is still allowed for scripts).

## Known limitations

- One Supabase Auth per data plane. The same email on two tenants in one pool is the same
  auth user (with separate memberships) and therefore the same password.
- Plan limits are enforced for branches, products, tables and staff. Other limits (orders, storage) are not.
- Subscription payments are recorded by hand (no gateway yet).
- Product photo upload has not been run against real Supabase Storage or a real Cloudinary account.
- Direct UPI payments are verified by staff, not by software. Cashfree online payments are verified by the server
  but have only been tested against a local stand-in, not Cashfree's real sandbox (see PAYMENTS.md checklist).
- Cashfree settlements are not reconciled into `payment_reconciliation` yet.
- Plan downgrades do not remove existing rows above the new limit; they only block new ones.
- Vercel Cron's minimum interval depends on the Vercel plan.
