# Database design

Two independent schemas:

- **Control plane**: `supabase/control-plane/migrations`, one Supabase project.
- **Tenant data plane**: `supabase/tenant/migrations`, applied to every shared pool and every
  dedicated database.

Conventions used everywhere:

- Every tenant table has `tenant_id uuid not null`, and child tables reference parents with
  composite FKs `(tenant_id, parent_id)`. The database itself rejects a row that points at
  another tenant's data.
- Money is `bigint` minor units (paise). Rates are integer basis points (`500` = 5%).
- `created_at`/`updated_at` are maintained by triggers (`app.touch_updated_at`).
- Ledgers are append-only (`app.prevent_mutation`): `audit_logs`, `order_status_history`,
  `stock_movements`, `loyalty_transactions`, `customer_consents`, `platform_audit_logs`.
- Soft state lives in enums with CHECKs; transitions are enforced in triggers.

## Tenant schema (77 tables)

```mermaid
erDiagram
  tenants ||--|| business_profile : has
  tenants ||--o{ branches : has
  branches ||--o{ restaurant_tables : has
  restaurant_tables ||--o| qr_codes : "active QR"
  roles ||--o{ role_permissions : grants
  permissions ||--o{ role_permissions : ""
  profiles ||--o| staff_profiles : "member of tenant"
  roles ||--o{ staff_profiles : assigned
  categories ||--o{ products : contains
  products ||--o{ product_variants : has
  products ||--o{ product_addons : ""
  addon_groups ||--o{ addons : has
  products ||--o{ recipes : "versioned"
  recipes ||--o{ recipe_ingredients : uses
  ingredients ||--o{ recipe_ingredients : ""
  ingredients ||--|| ingredient_stock : "per branch"
  ingredients ||--o{ stock_movements : ledger
  customers ||--o{ orders : places
  branches ||--o{ orders : ""
  orders ||--o{ order_items : contains
  order_items ||--o{ order_item_addons : ""
  orders ||--o{ order_status_history : ledger
  orders ||--o| kitchen_tickets : "price-free mirror"
  orders ||--o{ payments : paid_by
  payments ||--o{ refunds : ""
  customers ||--o| loyalty_accounts : has
  loyalty_accounts ||--o{ loyalty_transactions : ledger
  customers ||--o{ customer_consents : ledger
  suppliers ||--o{ purchase_orders : ""
  purchase_orders ||--o{ goods_receipts : ""
  orders ||--o{ outbox_events : "side effects"
```

| Migration | Tables / objects |
|---|---|
| `…0100_foundation` | tenants (mirror of control-plane status/features), profiles, permissions, roles, role_permissions, business_profile, branches, branch_settings, business_hours, tax_settings, staff_profiles, staff_shifts, staff_sessions, audit_logs; authz helpers |
| `…0200_menu_tables` | kitchen_stations, categories, products, product_branch_overrides, product_variants, addon_groups, addons, product_addons, product_availability, restaurant_tables, qr_codes, table_sessions |
| `…0300_customers_loyalty` | customers, customer_addresses, customer_consents (+ `customer_consent_state` view), customer_notes, reservations, loyalty_settings, membership_tiers, loyalty_accounts, loyalty_transactions, coupons, customer_feedback |
| `…0400_orders_payments` | order_counters, orders, order_items, order_item_addons, order_status_history, coupon_redemptions, kitchen_tickets, payments, payment_webhooks, refunds, payment_reconciliation; `transition_order` RPC |
| `…0500_inventory_purchasing` | units, ingredients, ingredient_stock, stock_batches, stock_movements, stock_adjustments(+items), recipes, recipe_ingredients, suppliers, purchase_orders(+items), goods_receipts(+items), purchase_invoices, purchase_payments; views recipe_costs, ingredient_cost_history, supplier_balances |
| `…0600_finance_notifications` | expense_categories, expenses, expense_attachments, whatsapp_templates, notification_preferences, notification_logs, notification_webhooks, outbox_events; `claim_outbox_events` |
| `…0700_rls` | All RLS policies and grants; Realtime publication |
| `…0800_seed_bootstrap_storage` | 41 permissions, system units, default role matrix, `bootstrap_tenant`, `attach_tenant_owner`, `find_auth_user_id`, `sync_tenant_state`; storage buckets/policies |
| `…0900_audit_triggers` | Row-change audit on sensitive tables (secrets such as `pos_pin_hash` stripped) |
| `…1215_phase6_whatsapp` | whatsapp_settings, private.integration_secrets; notification queue RPCs, outbox completion, POS consent (`create_pos_order_v2`) |

### Authorization functions (SECURITY DEFINER, `app` schema)

| Function | Meaning |
|---|---|
| `app.is_tenant_member(tenant)` | Active staff profile for `auth.uid()` |
| `app.has_permission(tenant, key)` | Via the member's role (owners have all); false when the tenant is suspended or closed |
| `app.has_branch_access(tenant, branch)` | Branch in the member's `branch_ids` (NULL = all branches) |
| `app.can_write(tenant)` | Tenant status is `active` (not suspended / read_only / closed) |
| `app.is_owner(tenant)` | Member's role has `is_owner` |
| `app.can_assign_role(tenant, role)` | Owner, or the role's permissions are a subset of the caller's own (never the owner role) |
| `app.can_assign_branches(tenant, branches)` | Caller has all branches, or the requested set is within their own (NULL = all only for all-branch callers) |
| `app.tenant_limit(tenant, key)` | Plan limit mirrored on the data-plane `tenants` row (NULL = unlimited) |

Policies combine them, for example `using (app.has_permission(tenant_id,'menu.view'))` and
`with check (app.can_write(tenant_id) and app.has_permission(tenant_id,'menu.manage'))`.
`anon` has no table access at all; the public QR menu will be served through server code.

### AI assistant (Phase 10)

- Permission `assistant.use` (admin and manager by default) maps to plan feature `ai_assistant`.
- `business_profile.assistant_enabled` is the business switch (off by default).
- `assistant_usage` has one row per question: outcome, model, tokens and tool calls (never the
  question text). Staff read their own rows; `settings.manage` reads all of them.

### Plan features (Phase 9)

`app.permission_feature(permission)` maps a permission to the plan feature it needs; `app.has_permission` requires
both the role permission and that feature in `tenants.features`. `public.report(tenant, kind, branch, from, to)`
returns sales / items / hours / staff / profit as JSON (see `docs/API.md`).

### Business rules enforced in the database

- **Orders**
  - The status state machine (`app.order_transition_allowed`) mirrors `src/domain/orders/state-machine.ts`.
    A unit test parses the SQL and asserts both are identical.
  - Amounts are locked after `pending_payment`.
  - A CHECK requires `total = subtotal − discount + tax(if exclusive) + service + delivery + round_off`.
  - `idempotency_key` is unique per tenant.
  - Cancelling requires a reason.
- **Payments**: `captured` requires `verified_at`. Webhook events are unique per provider.
  Refunds are capped at the captured amount.
- **Inventory**
  - Unit conversion is handled by `app.convert_qty`.
  - Stock deduction happens at the configured stage, idempotently per order and ingredient.
  - Reversal runs on cancel/refund.
  - Stock cannot go negative unless `allow_negative_stock` is set.
- **Loyalty**: the balance can never go below 0, and each source event awards at most once
  (`source_key`).
- **Staff**: nobody can grant the owner role or edit their own role. Only owners edit
  role permissions. A non-owner can only assign roles and branches within their own
  (`app.can_assign_role`, `app.can_assign_branches`). `pos_pin_hash` has no column grant to
  `authenticated` and is only written through `set_staff_pos_pin` / `set_own_pos_pin`; it must look like
  an scrypt hash. `email` is filled from `auth.users` and is not writable.
- **Plan limits**: `app.enforce_plan_limit` triggers on branches, products, tables and staff raise
  `PL001` when an insert or re-activation would exceed the plan (serialized with an advisory lock).
  Service-role writes (provisioning) are exempt.
- **QR codes**: `rotate_table_qr` deactivates the old code and links it to the new one in one statement.
- **QR orders** (`create_qr_order`, service role only): re-checks that the QR code, table, branch and tenant are
  active and the branch accepts QR orders, that every product is live in the tenant, and that the line subtotals add
  up; the existing CHECK enforces the total identity. Orders start `pending_payment`/`unpaid` (or `confirmed` when
  `cash_orders_require_staff` is off) and only confirmed orders produce kitchen tickets.
  `confirm_unpaid_order` is the staff path from `pending_payment` to `confirmed` without a payment; it never
  changes `payment_status`.
- **Direct UPI (Phase 4)**: `payment_settings` (one row per tenant; read by members, written with `settings.manage`;
  enabling needs a valid UPI ID and payee name). `payments.provider` is `razorpay` or `upi_direct`; a `upi_direct`
  payment can only be captured with `verification_source = 'manual'` (a staff action), never automatically. At most
  one open (`created`) UPI claim per order. Customers' references are stored in `payments.customer_reference`.
  Nobody writes `payments` directly: claims, captures and rejections go through `claim_upi_payment`,
  `record_order_payment` and `reject_upi_claim`.
- **Cashfree (online payments)**: `payment_settings.cashfree_*` (App ID, mode, `cashfree_verified_at`; staff may
  only toggle `cashfree_enabled`, which needs tested keys). `payments.provider = 'cashfree'` rows are created by
  `start_gateway_payment` (priced from the order), captured only by `apply_gateway_result` with
  `verification_source` `provider_fetch`/`webhook`. Refunds: `request_gateway_refund` (staff, `payments.refund`) and
  `set_refund_result` (server). See PAYMENTS.md.
- **POS (Phase 5)**: `create_pos_order` is service-role only so prices always come from the server's pricing; it
  switches to the cashier's identity with `app.act_as` and re-checks their permissions. POS orders start `confirmed`
  (straight to the kitchen); counter payments are captured with `verification_source = 'manual'` and must equal the
  total. `day_closings` stores one append-only row per branch and business day; totals come from `app.day_summary`
  (captured payments of that day's orders) and `difference_minor` is generated (counted − expected cash).
- **WhatsApp (Phase 6)**: `whatsapp_settings` is readable by tenant members (staff need the mode for click-to-send)
  and writable with `integrations.manage`; staff cannot set the connection status columns (column grants). Gateway
  API keys live in `private.integration_secrets` (not exposed by the API, service-role RPCs only, ciphertext only).
  Whether a message goes out is decided in `queue_order_notification`: gateway mode, update switched on, phone,
  latest `whatsapp`/`transactional` consent granted, event less than 2 hours old. Every decision is a
  `notification_logs` row, unique per order + event, so retries never send twice.
- **Offers, coupons and points (Phase 7)**: `coupons` gained `auto_apply` (automatic offers), `channels`
  (`qr`/`pos`), `first_order_only`, `valid_days`, `valid_from`/`valid_to` (local time window, may wrap midnight) and
  `description`; `orders` gained `coupon_discount_minor` and `loyalty_discount_minor`. `app.coupon_problem` is the
  single rule for whether a coupon applies (active, dates, branch, channel, day/time in the branch's timezone,
  minimum bill, total and per-customer limits, first order, phone needed). `app.apply_promotions` runs inside
  `create_qr_order_v2` / `create_pos_order_v2`: it locks the coupon, re-checks it, writes `coupon_redemptions` and the
  redeem ledger row (`order:<id>:redeem`), and points are POS-only, capped by `loyalty_settings`. A deferred
  constraint trigger requires `discount_minor = coupon_discount_minor + loyalty_discount_minor`.
  `app.orders_loyalty_hook` earns `floor(total × rate)` points when an order is completed and paid
  (`order:<id>:earn`) and updates the customer's visits/spend; cancel/refund reverses the redemption, returns used
  points and takes earned points back (never below 0). `adjust_loyalty_points` is the only staff write to the
  ledger from the app. No new tables (still 77).
- **Purchasing**: approving a purchase order requires `purchases.approve`.
- **Inventory & purchasing (Phase 8)**: `authenticated` lost insert/update/delete on `stock_adjustments`,
  `stock_adjustment_items`, `purchase_orders`, `purchase_order_items`, `goods_receipts`, `goods_receipt_items`,
  `recipes`, `recipe_ingredients` and `stock_batches`. Writes go through security-definer functions that re-check
  permission and branch access: `post_stock_adjustment` (count/wastage/damage/expiry/correction; wastage can't
  exceed stock on hand), `save_recipe` (new version each save), `save_purchase_order` (drafts only; totals computed
  in SQL), `set_purchase_order_status` (submit/approve/cancel/close), `receive_goods` (PO must be approved, lines and
  supplier/branch must match, no over-receipt; writes batches, `purchase_receipt` movements in the stock unit and the
  PO status) and `set_inventory_settings`. `app.next_doc_number` gives `PO-0001`/`GRN-0001` per tenant under an
  advisory lock. New view `ingredient_stock_levels` (security invoker, so RLS applies): one row per ingredient ×
  branch with quantity and `is_low`. Ingredients, suppliers, expenses and expense categories are still written
  directly under RLS. No new tables (still 77).
- **Menu photos**: `products.image_path` / `categories.image_path` hold either a Supabase Storage path
  (`<tenant id>/products/<uuid>.jpg`) or a Cloudinary reference `cld:<cloud>/v<version>/<public id>.<format>`.

## Control-plane schema

| Table | Purpose |
|---|---|
| platform_users | SaaS staff: `super_admin`, `support`, `billing`, `operations`. `mfa_required` (default true): `cp.platform_role()` needs an `aal2` session |
| subscription_plans | Plans, editable in the console; prices start at 0 and are never hardcoded |
| data_planes | Shared pools and dedicated projects (URL, status, capacity) |
| tenants | Business, owner, slug (validated + reserved list), lifecycle status, reasons |
| tenant_domains | Subdomain / custom domains, verification state |
| tenant_infrastructure | Model, data plane, provider project refs |
| tenant_deployments | Vercel project/deployment for Enterprise |
| tenant_subscriptions | One live subscription per tenant; `needs_sync` / `last_synced_at` push plan and access changes to the data plane |
| platform_invoices | Subscription invoices: number, period, subtotal/tax/total, due date, status (open / paid / void), plan + cycle snapshot, manual payment method/reference, who recorded it, void reason. One non-void invoice per subscription period |
| usage_snapshots | Monthly usage per business (orders, staff, branches, products, WhatsApp messages), captured daily |
| platform_settings | One row: seller details, invoice prefix, tax %, due days, payment instructions (super_admin / billing edit) |
| email_outbox | Billing emails (deduped by key), leased by `cp_claim_emails`, sent through Resend with retries |
| private.invoice_counters | Per-month invoice number sequence |
| tenant_integrations | Integration metadata; secrets live in `private.secrets` |
| private.secrets | AES-256-GCM ciphertexts, unique per (owner_type, owner_id, name), service role only |
| provisioning_jobs, provisioning_job_events | Durable job engine + timeline |
| support_access_grants | Support access: reason, 1–24 h, `status` requested → approved/declined → revoked/expired, owner's decision and time. One open request per staff member and business |
| platform_audit_logs | Append-only platform audit |
| private.rate_limits | Fixed-window counters behind `cp_rate_limit_hit` |

### Billing functions (service role only)

- `cp_run_billing(now)`: trials, renewals, overdue → past_due + grace, grace over → suspended; queues emails.
- `cp_mark_invoice_paid(invoice, method, reference, actor, paid_at)`, `cp_void_invoice(invoice, reason, actor)`:
  restore a limited subscription when nothing is left unpaid.
- `cp_change_plan(tenant, plan, cycle)`: new price snapshot from the plan, `needs_sync`.
- `cp_claim_emails(limit)`: outbox lease.

## Running the SQL tests

The suites run against plain Postgres 15+ with a small Supabase stub (`tests/sql/supabase-stub.sql`):

```bash
PG_TEST_URL=postgresql://postgres@localhost:5432/postgres npm run test:sql
```

They recreate the `cafeos_tenant_test` and `cafeos_control_test` databases, apply all
migrations, and assert behaviour as real roles (`authenticated`, `anon`, `service_role`)
with JWT claims.
