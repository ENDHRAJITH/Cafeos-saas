# Security model

## Principles

1. **Three independent checks.** The proxy (UX only), the server Data Access Layer
   (`requirePlatformUser` / `requireStaff` / `assertStaff`) and Postgres RLS each authorize
   on their own. A bug in one layer does not expose data.
2. **The browser is untrusted.** Prices, discounts, tax, table identity and payment amounts
   are computed or verified on the server. Order totals are checked by a DB constraint.
3. **A redirect is not a payment.** Orders reach `confirmed` only through server-side payment
   verification (signature + provider fetch, once a gateway exists) or an authorized staff action (cash, card, or a
   direct-UPI payment the staff member checked), never through
   the public `transition_order` RPC.
4. **Least privilege for keys.**

| Key | Where it lives | Who uses it |
|---|---|---|
| Control-plane service role | Shared deployment env only | Provisioning, registration, platform admin after role check |
| Data-plane service keys | `private.secrets` (AES-256-GCM) | Decrypted server-side per request; never sent to the browser |
| Enterprise deployment | Its own data-plane keys only | Holds **no** control-plane keys |
| Provider tokens (Supabase Mgmt, Vercel) | Shared deployment env | Provisioning worker only |
| Cashfree Secret Key, WhatsApp gateway key | Tenant DB `private.integration_secrets` (AES-256-GCM, AAD = tenant + name) | Server routes for that tenant; UI sees the last 4 characters |

No variable is `NEXT_PUBLIC_*`. Everything that touches Supabase runs on the server, and
`server-only` imports make accidental client bundling a build error.

## Tenant isolation

- `tenant_id` + RLS on every tenant table. Composite FKs block cross-tenant references.
- `anon` has no grants on any tenant table.
- Staff membership is checked at sign-in **and** on every request (`loadStaffContext`).
  Sharing a pool's Supabase Auth user between two tenants grants nothing without an active
  `staff_profiles` row in each.
- A tenant host serves only its own `/t/<slug>` (the proxy returns 404 for other slugs).
- Suspended / closed tenants:
  - `app.has_permission` returns false, so the tenant can read nothing.
  - `app.can_write` blocks writes for `read_only`.
  - The app shows an "unavailable" page.

## Staff management (Phase 2)

- Privilege escalation is blocked in RLS, not just in the UI: a manager cannot create or edit a
  staff member with more permissions or more branches than they have, and nobody edits their own row.
- POS PINs are hashed with scrypt (N=16384) and a random salt. Weak PINs (repeated or sequential digits)
  are rejected. The hash column cannot be selected by any tenant user.
- Invites check the role, branch set and plan limit (`check_staff_assignment`) **before** creating an
  auth user, and remove the auth user again if the profile insert fails. The response is the same
  whether or not the email already had a login.
- QR tokens are 128 random bits. The QR landing page reveals only the business, branch and table name
  for active codes; the SVG endpoint is staff-only.
- Menu images are checked by magic bytes (JPEG/PNG/WebP), not by the declared MIME type, and stored
  under the tenant's own folder, where storage RLS applies.

## Customer QR ordering (Phase 3)

- Customers never get a database session. The server resolves the tenant from the URL and the table from the QR
  token, loads the menu with the service role scoped to that tenant and branch, and writes through one
  service-role-only function.
- The browser sends identifiers and quantities only. Names, prices, tax, service charge, totals and the table are
  derived on the server; the browser's total is compared (to catch price changes) but never stored.
- Checkout is idempotent per key and rate-limited per IP and per QR code. Order tracking needs the order id plus the
  secret checkout key, compared in constant time.
- Consent is recorded only when the customer ticks a box, with the exact wording, IP and user agent as evidence.
- Unpaid orders reach the kitchen only after a staff member confirms them (unless the branch turns that off).

## Payments (Phase 4: direct UPI)

- The UPI link and QR are built on the server from the stored order total; the browser cannot change the amount.
- A customer's "I've paid" is only a claim (`payment_status = pending`). It never confirms the order or marks it
  paid. Only a staff member with `payments.record_manual` and access to the branch can capture it, after checking
  their UPI app or bank. A DB constraint forbids capturing a `upi_direct` payment without manual verification.
- Claims need the order id plus the secret checkout key (checked again in the database) and are rate-limited.
- Every capture, rejection and settings change is audited. Payments cannot be inserted or updated directly, even by
  owners.
- The UPI ID is not a secret (customers see it), so it is stored in `payment_settings`, not `private.secrets`.
  Gateway keys, when a gateway is added, will go in `private.secrets`.

## POS, kitchen and day close (Phase 5)

- The POS screen sends identifiers, quantities and payment split only. The server prices the bill from the branch
  catalogue (read with the service role after `assertStaff`), and the database function, callable only by the
  service role, re-checks the cashier's permissions as that cashier. A cashier cannot call it with made-up prices.
- Kitchen staff read `kitchen_tickets` only: no prices, totals or customer phone numbers. Their buttons read the
  ticket's status, and `transition_order` checks the permission for each target status.
- The customer display shows order numbers only.
- Day-close rows are computed in the database, cannot be edited or deleted, and are audited. Closing needs the new
  `pos.close_day` permission.

## WhatsApp (Phase 6)

- The gateway API key is write-only in the UI: it is encrypted on the server (AES-256-GCM, AAD
  `tenant:<id>:<name>`) and stored in the tenant data plane's `private` schema, reachable only through
  service-role functions. The page shows its last 4 characters. Audit rows record that it changed, never the value.
- SSRF guard: the server calls the gateway URL, so it must be `https`, a public domain name (no IP literals,
  `localhost`, `.local`/`.internal` names, credentials, query strings or unusual ports); redirects are refused and
  calls time out after 10 s. `WHATSAPP_GATEWAY_ALLOW_INSECURE=true` disables this for local testing only.
- Messages go only to customers whose latest WhatsApp order-update consent is "granted" (QR checkout tick box or the
  cashier's tick box after asking). There is no marketing message type.
- Sending happens after the order change is committed (outbox + worker), so a WhatsApp failure never blocks or rolls
  back an order.
- The unofficial gateway is against WhatsApp's terms; the settings page warns about bans before it is used.
- Phone numbers are masked in the message log.

## Offers, coupons and points (Phase 7)

- The browser never sends a discount. QR checkout and the POS send a code (and, at the POS, a number of points); the
  server re-prices the cart, asks the database for the coupon amount, and the order transaction re-checks the coupon
  with the row locked. An order whose discount isn't exactly coupon + points is refused at commit.
- Points can only be spent at the POS by staff (`pos.use`), never on the public QR page, because a mobile number is
  not proof of identity. The QR page only shows points *earned* on that order (order id + secret checkout key).
- Coupon quotes on the public QR page are rate-limited (40 per 10 minutes per IP) and only say why a code can't be
  used, not which codes exist. Automatic offers get random `AUTO-…` codes that can't be typed.
- Manual point changes need `loyalty.manage` and a reason, are checked again inside `adjust_loyalty_points` and are
  audit-logged. Cashiers can look customers up (`customers.view`) but can't change points, offers or notes.
- Customer search input is reduced to digits/letters before it reaches the PostgREST filter.

## Inventory, purchasing and photos (Phase 8)

- Stock, recipes, purchase orders and goods receipts can't be written directly through the API; only the Phase 8
  functions can, and each re-checks the permission (`inventory.manage`, `recipes.manage`, `purchases.manage`,
  `purchases.approve`) and branch access. PO totals, unit conversion and costs are computed in the database, not
  taken from the browser.
- Approval is separate from ordering: a manager can create and receive POs but not approve them by default.
- Cloudinary: `CLOUDINARY_URL` (with the API secret) is read only on the server; uploads are signed there. The
  browser never receives the secret or an upload preset. Files are type-checked by their bytes, size-limited, named
  with a random UUID under `cafeos/<tenant id>/…`, uploaded with `overwrite=false`, and deletes are limited to the
  business's own folder. `CLOUDINARY_API_BASE` is ignored in production builds unless
  `CLOUDINARY_ALLOW_TEST_API=true` (testing only), so a bad env value can't send uploads elsewhere.

## Plans, reports and billing (Phase 9)

- Plan features are checked in `app.has_permission`, so RLS, every RPC and every server action refuse a module
  the plan doesn't include, even if someone calls the API directly. Owners are not exempt.
- `public.report()` re-checks `reports.view` (and `reports.financial` for profit), the plan, that the branch
  belongs to the business and that the staff member can see it. Nothing in a report comes from the browser except
  the date range and branch id, both validated.
- CSV exports neutralise spreadsheet formulas (`=`, `+`, `-`, `@`, tab, CR at the start of a cell) and are sent
  `no-store`.
- Billing tables (`platform_settings`, `email_outbox`, invoices) are not readable by `anon` or tenant users; the
  business billing page reads its own invoices server-side with the service role, always filtered by its own
  tenant id after checking `settings.manage`.
- Manual payments need super_admin or billing, a method, a reference and a date, and are audited
  (`invoice.paid`, `invoice.voided`, `subscription.plan_changed`, `billing.settings_saved`). Voids need a reason.
- Emails escape every value from the database (business name, invoice text). `RESEND_API_BASE` is ignored in
  production unless `RESEND_ALLOW_TEST_API=true` (testing only).
- The billing cron needs `CRON_SECRET`.

## Platform staff and tenant data

Platform roles see platform data: tenants, plans, jobs and audit. They do **not** have
logins to tenant data planes. `support_access_grants` is the only path to support access (Phase 10):

1. A `super_admin`, `platform_admin` or `support` user asks from the tenant page, giving a
   reason (≥ 10 characters) and a duration of 1–24 hours. Nothing is visible yet.
2. The **business owner** (no other role) approves or declines in Settings → Support access.
   The clock starts at approval. They can end it at any time; it also expires on its own.
3. While it is live, only the staff member who asked can open a read-only support view.
   It shows counts, branch names, WhatsApp connection health and the latest orders' number,
   status and total. Customer names, phones, notes, payment references and secrets are not
   queried.
4. Every request, decision and view is written to `platform_audit_logs`. Owner decisions and
   every view are also written to the business's own `audit_logs` (`actor_type =
   platform_support`).

The grant functions (`cp_request/decide/revoke_support_access`, `cp_active_support_grant`)
are `service_role` only. The server checks the platform role or owner role first, and SQL
tests prove a support user cannot approve their own request or edit grant rows.

## Platform MFA

- `platform_users.mfa_required` defaults to true. `cp.platform_role()` returns a role only
  when the session JWT is `aal2`, so **every** RLS read policy in the control plane needs a
  completed TOTP check. An `aal1` session can read only its own `platform_users` row.
- The app sends a signed-in user to `/platform/mfa` to enrol (QR code plus manual key) or to
  enter a code. Server actions refuse until the session is `aal2`. Attempts are rate-limited
  (8 per 15 min), and success and failure are audited.
- If a staff member loses their phone, a super admin removes the factor in the Supabase
  dashboard (Authentication → Users → the user → MFA). The user then enrols again.

## Secrets

- AES-256-GCM with a random 96-bit IV. The AAD is `owner_type:owner_id:name`, so a ciphertext
  copied onto another row fails authentication.
- `private.secrets` is reachable only through `cp_put_secret` / `cp_get_secret(_v2)`, which are
  granted to `service_role` only. A SQL test proves a super-admin JWT cannot read them.
- Each secret stores its key version. Decryption picks the key by version from
  `SECRETS_ENCRYPTION_KEY` (current) or `SECRETS_PREVIOUS_KEYS` (older ones).
- **Rotation:** move the current key into `SECRETS_PREVIOUS_KEYS` as `<version>:<key>`, set a
  new `SECRETS_ENCRYPTION_KEY` and a higher `SECRETS_KEY_VERSION`, then deploy. The daily
  `/api/cron/maintenance` job (or a manual call) re-encrypts every control-plane secret and
  every data plane's integration secrets. It uses compare-and-swap, so a concurrent write is
  never lost. Once it reports `rewrapped` with no failures, remove the old key. This was
  tested end to end: rotate, re-encrypt, drop the old key, and the app still works.

## Abuse controls

- Registration and login are rate-limited per IP and per email through DB-backed counters
  (`cp_rate_limit_hit`), which **fail closed** if the DB is unreachable.
- Registration has a honeypot field.
- The cron endpoint requires `Authorization: Bearer $CRON_SECRET`, compared in constant time.
- Security headers are set in the proxy: `X-Frame-Options: DENY`, `nosniff`,
  `Referrer-Policy`, `Permissions-Policy`, HSTS, `Cross-Origin-Opener-Policy: same-origin` and a
  Content-Security-Policy. The CSP has `default-src 'self'`, `connect-src 'self'`,
  `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'` and `form-action 'self'`;
  images may come from any https origin (menu photos). `script-src` still allows
  `'unsafe-inline'`, because the App Router streams inline bootstrap scripts and cached pages
  cannot carry per-request nonces. No third-party script origin is allowed. Browser tests
  showed no CSP violations on public, staff or platform pages.
- AI assistant: same-origin check, JSON-only, a body size cap, and per-person (20/h) and
  per-business (200/day) limits in SQL. The model only gets read-only tools, which run under
  the staff member's own RLS session and are re-checked against their permissions.

## Auditing

- Platform actions write to `platform_audit_logs`: actor, action, target, IP, user agent,
  before and after values.
- Tenant changes to sensitive tables (roles, permissions, staff, settings, prices, payments,
  refunds, stock adjustments) are captured by DB triggers. They cannot be skipped by app
  code, and secret columns are stripped.
- Both audit tables are append-only (UPDATE/DELETE raise).

## Online payments (Cashfree)

- A Cashfree payment is captured only from what the server fetched from Cashfree's API. Browser redirects and
  webhook bodies are never treated as proof. Webhooks must also pass the HMAC check with that business's own secret.
- Amounts come from the order in the database; a mismatch never marks an order paid.
- Webhooks are deduplicated; capture and refund functions are idempotent; refunds cannot exceed the payment.
- Cashfree script/frame/form origins are allowed only on `/order/…` pages.
- Details: [PAYMENTS.md](PAYMENTS.md).

## Known gaps (tracked in ROADMAP.md)

- CSP `script-src` allows `'unsafe-inline'` (see above). Moving to nonces needs dynamic
  rendering of every page and should come with a payment gateway's scripts.
- Tenant staff accounts (owners included) have no MFA yet. MFA is enforced for platform staff
  only.
- Support access is read-only diagnostics. There is no impersonation, by design.
- Platform MFA reset is done in the Supabase dashboard; there is no in-app reset.
