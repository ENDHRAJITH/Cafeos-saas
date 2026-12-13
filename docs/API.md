# HTTP endpoints and server actions

Most mutations are **Next.js server actions**. Each one re-authorizes the caller and
validates input with zod (`src/lib/validation/`).

## Route handlers

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET, POST | `/api/cron/provisioning` | `Authorization: Bearer $CRON_SECRET` | Runs due provisioning jobs (≈50 s budget). 404 in dedicated mode |
| GET, POST | `/api/cron/billing` | `Authorization: Bearer $CRON_SECRET` | Daily: billing run, plan sync, billing emails, usage snapshots. Skipped in dedicated mode |
| GET | `/t/[tenant]/reports/export?kind=&preset=|from=&to=&branch=` | Staff session + `reports.view` (`reports.financial` for profit) | CSV download; 402 when the report isn't in the plan |
| GET, POST | `/api/cron/notifications` | `Authorization: Bearer $CRON_SECRET` | WhatsApp worker: outbox → queue → send (≈50 s budget). Works in shared and dedicated mode |
| GET, POST | `/api/cron/maintenance` | `Authorization: Bearer $CRON_SECRET` | Daily: re-encrypts secrets still on an older key version (control plane + every data plane). Returns counts only |
| POST | `/t/<slug>/assistant/ask` | Staff session + `assistant.use` + `ai_assistant` plan feature; same-origin; JSON ≤ 64 KB | AI assistant. Streams NDJSON events (`status`, `text`, `error`, `done`). 401/403/413/415/429/503 with a plain message |
| GET, POST | `/api/cron/payments` | `Authorization: Bearer $CRON_SECRET` | Every 10 min: re-checks open Cashfree payments and pending refunds with Cashfree (missed webhooks). Returns counts only |
| POST | `/api/payments/cashfree/<slug>` | Cashfree webhook signature (that business's secret) | Payment/refund webhook. 401 bad signature, 404 unknown business, 200 processed or duplicate, 500 = Cashfree retries. Status is re-fetched from Cashfree; the body is never trusted |
| GET | `/api/health` | none | Liveness: `{"status":"ok"}` |
| GET | `/api/health?deep=1` | none | Readiness: 200 / 503 with up/down per dependency, no internals |
| GET | `/t/<slug>/auth/confirm?token_hash&type` | one-time token | Verifies email OTP (invite/recovery/magiclink), sets session, activates a pending staff invite, redirects |
| GET | `/t/<slug>/qr/<qr_id>[?download=1]` | staff with `tables.view` | QR code as SVG. 404 for anyone else |
| GET | `/order/<slug>/<token>` | none | Customer menu, cart and checkout. Only active codes on active tables/branches resolve; noindex |
| GET | `/order/<slug>/o/<order_id>?k=<checkout key>` | order id + secret key | Customer order tracking; 404-style page for a wrong key |

## Server actions

| Action | File | Authorization |
|---|---|---|
| `registerTenant`, `checkSlugAvailable` | `app/register/actions.ts` | Public, rate-limited |
| `platformSignIn`, `platformSignOut` | `app/platform/auth-actions.ts` | Rate-limited; requires an active `platform_users` row |
| `approveTenant`, `rejectTenant`, `suspendTenant`, `reactivateTenant`, `retryProvisioning`, `runWorkerNow` | `app/platform/(console)/tenants/actions.ts` | super_admin / operations (per action) |
| `savePlan` | `app/platform/(console)/plans/actions.ts` | super_admin / billing, and RLS |
| `markInvoicePaid`, `voidInvoice`, `changeTenantPlan`, `saveBillingSettings`, `runBillingNow` | `app/platform/(console)/billing/actions.ts` | super_admin / billing; audited |
| `startMfaEnrollment`, `verifyMfa` | `app/platform/mfa/actions.ts` | Signed-in platform user before MFA; rate-limited; audited |
| `requestSupportAccess`, `endSupportAccess` | `app/platform/(console)/tenants/support-actions.ts` | super_admin / platform_admin / support; staff can only end their own grant; audited |
| `decideSupportAccess` | `app/t/[tenant]/(app)/settings/support/actions.ts` | Business owner only (`settings.manage` + owner role); audited in both logs |
| `setAssistantEnabled` | `app/t/[tenant]/(app)/assistant/actions.ts` | `settings.manage`; plan must include `ai_assistant`; audited in SQL |
| `registerSharedDataPlane`, `setDataPlaneStatus` | `app/platform/(console)/infrastructure/actions.ts` | super_admin / operations |
| `tenantSignIn`, `tenantSignOut`, `requestPasswordReset`, `setPassword` | `app/t/[tenant]/auth-actions.ts` | Rate-limited; membership checked |
| `saveBusinessProfile` | `app/t/[tenant]/(app)/settings/actions.ts` | `settings.manage`, and RLS |
| `saveBranch`, `archiveBranch` / `saveBranchSettings`, `saveHours`, `saveStation` | `app/t/[tenant]/(app)/branches/actions.ts` | `branches.manage` / `settings.manage`, and RLS |
| `saveTax` | `app/t/[tenant]/(app)/settings/taxes/actions.ts` | `settings.manage`, and RLS |
| `saveCategory`, `archiveCategory`, `saveProduct`, `archiveProduct`, `setProductAvailable`, `uploadProductImage`, `removeProductImage`, `saveVariant`, `removeVariant`, `setProductAddonGroups`, `saveBranchOverride`, `addAvailability`, `removeAvailability`, `saveAddonGroup`, `saveAddon`, `removeAddon` | `app/t/[tenant]/(app)/menu/actions.ts` | `menu.manage`, and RLS |
| `saveTable`, `addTables`, `regenerateTableQr`, `regenerateBranchQr`, `deleteTable` | `app/t/[tenant]/(app)/tables/actions.ts` | `tables.manage`, and RLS |
| `inviteStaff`, `resendInvite`, `updateStaff`, `setStaffStatus`, `setStaffPin`, `clearStaffPin`, `createRole`, `deleteRole`, `setRolePermissions` | `app/t/[tenant]/(app)/staff/actions.ts` | `staff.manage` (permissions: owner only), escalation guards in the DB; invites rate-limited 30/h |
| `setOwnPin` | `app/t/[tenant]/(app)/staff/actions.ts` | Any active member, own profile only |
| `placeQrOrder` | `app/order/[tenant]/[token]/actions.ts` | Public. Rate-limited; tenant from the URL, table from the QR token; prices from the server |
| `confirmOrder` / `advanceOrder` / `cancelOrder` | `app/t/[tenant]/(app)/orders/actions.ts` | `orders.update_status` / `kitchen.update` or `orders.update_status` / `orders.cancel`, plus branch access in the DB |
| `clearTable` | `app/t/[tenant]/(app)/tables/actions.ts` | `tables.manage` |
| `savePaymentSettings` | `app/t/[tenant]/(app)/settings/payments/actions.ts` | `settings.manage`, and RLS |
| `saveCashfreeKeys` / `setCashfreeEnabled` / `removeCashfreeKeys` | `app/t/[tenant]/(app)/settings/payments/actions.ts` | `settings.manage`. Keys are tested with Cashfree, the secret is encrypted, and "on" is refused by the DB until keys were tested |
| `startOnlinePayment` | `app/order/[tenant]/o/[id]/actions.ts` | Order id + secret order key, rate limited. Creates the Cashfree order priced from the DB |
| `refundOnlinePayment` | `app/t/[tenant]/(app)/orders/actions.ts` | `payments.refund` + branch access (in the DB); idempotent per form key |
| `recordPayment` / `rejectPaymentClaim` | `app/t/[tenant]/(app)/orders/actions.ts` | `payments.record_manual`, plus branch access in the DB |
| `createPosOrder` | `app/t/[tenant]/(app)/pos/actions.ts` | `pos.use` + `orders.create` (+ `payments.record_manual` to take payment); re-priced on the server; the DB re-authorizes the cashier |
| `advanceTicket` | `app/t/[tenant]/(app)/kitchen/actions.ts` | `kitchen.update` (accept / cooking / ready), `orders.update_status` (picked up); reads the ticket, not the bill |
| `saveWhatsAppSettings`, `forgetGatewayKey` | `app/t/[tenant]/(app)/settings/whatsapp/actions.ts` | `integrations.manage`; settings written through RLS, API key encrypted then stored with the service role |
| `connectWhatsApp`, `checkWhatsApp`, `disconnectWhatsApp`, `sendTestMessage` | same | `integrations.manage`; gateway mode must be saved; 30 calls/min per tenant, 5 test messages / 10 min |
| `quoteQrCheckout` | `app/order/[tenant]/[token]/actions.ts` | Public. Rate-limited 40/10 min per IP; tenant/branch from the QR token; returns the offer or code discount and why a code can't be used |
| `quotePosBill` | `app/t/[tenant]/(app)/pos/actions.ts` | `pos.use` + branch access; customer by mobile number (visits, spend, points), offer/code discount |
| `saveCoupon`, `setCouponActive`, `deleteCoupon` | `app/t/[tenant]/(app)/offers/actions.ts` | `loyalty.manage`, and RLS; used coupons can only be switched off |
| `saveLoyaltySettings` | `app/t/[tenant]/(app)/settings/loyalty/actions.ts` | `loyalty.manage`, and RLS |
| `adjustPoints` | `app/t/[tenant]/(app)/customers/[id]/actions.ts` | `loyalty.manage`, re-checked by `adjust_loyalty_points`; audited |
| `addCustomerNote` | same | `customers.manage`, and RLS |
| `closeDay` | `app/t/[tenant]/(app)/day-close/actions.ts` | `pos.close_day`, plus branch access in the DB |
| `claimUpiPaid` | `app/order/[tenant]/o/[id]/actions.ts` | Public. Needs the order id + secret checkout key; rate-limited 30/10 min per IP and 6/10 min per order; only records a claim |
| `uploadCategoryImage`, `removeCategoryImage` | `app/t/[tenant]/(app)/menu/actions.ts` | `menu.manage`; Cloudinary when configured, else Supabase Storage |
| `saveIngredient`, `archiveIngredient`, `postAdjustment`, `saveRecipe`, `saveInventorySettings` | `app/t/[tenant]/(app)/inventory/actions.ts` | `inventory.manage` / `recipes.manage` / `inventory.manage`+`settings.manage`, re-checked in SQL |
| `saveSupplier`, `savePurchaseOrder`, `setPoStatus`, `receiveGoods` | `app/t/[tenant]/(app)/purchases/actions.ts` | `suppliers.manage` / `purchases.manage`; approve needs `purchases.approve` (checked in SQL) |
| `saveExpense`, `deleteExpense`, `saveExpenseCategory` | `app/t/[tenant]/(app)/expenses/actions.ts` | `expenses.manage`, and RLS |

All tenant actions go through `tenantAction()` (`src/lib/tenant-action.ts`), which loads the
staff context, checks the permission and maps database errors to safe messages.

## Database RPCs (tenant data plane)

| Function | Grant | Notes |
|---|---|---|
| `transition_order(order_id, to, reason)` | authenticated | Per-target permission; cannot confirm |
| `bootstrap_tenant(...)`, `attach_tenant_owner`, `find_auth_user_id`, `sync_tenant_state` | service_role | Provisioning |
| `claim_outbox_events(limit, lease)` | service_role | Notification worker |
| `accept_staff_invite(tenant)` | authenticated | Own invited profile → active |
| `check_staff_assignment(tenant, role, branches)` | authenticated | Pre-check before an invite creates an auth user |
| `set_staff_pos_pin(staff, hash)` | authenticated | Same authority as editing that staff member |
| `set_own_pos_pin(tenant, hash)` | authenticated | Own profile only |
| `set_business_hours(branch, hours)` | authenticated | `settings.manage` + branch access |
| `rotate_table_qr(table, token)` | authenticated | `tables.manage` + branch access |
| `create_qr_order(tenant, qr_token, idempotency_key, order, items, consent)` | service_role | Atomic, idempotent QR order: customer, consents, table session, order, items, extras |
| `confirm_unpaid_order(order)` | authenticated | `orders.update_status` + branch access; pending_payment → confirmed for `unpaid` / `failed` orders (not while a UPI claim is open), payment status unchanged; audited |
| `close_table_session(table)` | authenticated | `tables.manage` + branch access; refused while the session has open orders |
| `create_pos_order(tenant, actor, branch, idempotency_key, order, items, payments)` | service_role | Runs as `actor` (`app.act_as`) and checks `pos.use`, `orders.create`, branch access and (for payments) `payments.record_manual`; idempotent; payments must equal the total |
| `preview_business_day(branch, date)` / `close_business_day(branch, date, opening_float, counted_cash, notes)` | authenticated | `pos.close_day` + branch access; totals from `app.day_summary`; one close per branch and day |
| `put_integration_secret`, `get_integration_secret`, `integration_secret_hint`, `delete_integration_secret` | service_role | Ciphertext only (encrypted by the app); save/delete audited without the value |
| `queue_order_notification(tenant, order, event, event_at)` | service_role | Order updates only (`order_confirmed/ready/cancelled`); needs gateway mode, the update switched on, a phone and granted WhatsApp consent, else a `skipped` log row; events > 2 h old ignored; deduped per order + event |
| `claim_due_notifications(limit)` / `finish_notification(id, ok, provider_id, error, retry)` | service_role | Worker lease (5 min, `SKIP LOCKED`), exponential backoff, max 5 attempts |
| `complete_outbox_event(id, ok, error)` | service_role | Marks a claimed outbox event done / failed (dead after 8 attempts) |
| `set_whatsapp_connection(tenant, state, error)` | service_role | Gateway connection status shown on the settings page |
| `create_pos_order_v2(...)` | service_role | `create_pos_order` plus `order.whatsapp_consent` → consent ledger row |
| `quote_promotions(tenant, branch, channel, subtotal, code, phone)` | service_role | Offer or code for this bill (`app.coupon_problem` decides), the customer by phone and loyalty rules; read-only |
| `create_qr_order_v2(..., coupon)` / `create_pos_order_v2(..., payments, coupon, points)` | service_role | Order creation + `app.apply_promotions`: coupon locked and re-checked, redemption row, points redeemed (POS only) through the ledger; the order's discount must equal coupon + points (deferred trigger) |
| `adjust_loyalty_points(customer, points, note)` | authenticated | `loyalty.manage`; reason required; balance can't go below 0; audited `loyalty.adjusted` |
| `claim_upi_payment(tenant, order, order_key, reference)` | service_role | Customer "I've paid": one open `upi_direct` claim per order, `payment_status` → `pending`; never captures |
| `record_order_payment(order, method)` | authenticated | `payments.record_manual` + branch access; cash / upi / card; captures the open UPI claim (or closes it); paid `pending_payment` orders are confirmed; audited |
| `reject_upi_claim(order, reason)` | authenticated | `payments.record_manual` + branch access; claim → failed (`not_received`), order `payment_status` → `failed`; audited |
| `post_stock_adjustment(tenant, branch, kind, notes, items)` | authenticated | `inventory.manage` + branch; count / wastage / damage / expiry / correction |
| `save_recipe(tenant, product, variant, yield, notes, items)` | authenticated | `recipes.manage`; new version per save, empty items removes; audited |
| `save_purchase_order(tenant, po, branch, supplier, expected, notes, items)` | authenticated | `purchases.manage` + branch; drafts only; totals in SQL |
| `set_purchase_order_status(po, action, reason)` | authenticated | submit / approve (`purchases.approve`) / cancel (reason) / close |
| `receive_goods(tenant, branch, supplier, po, notes, items)` | authenticated | `purchases.manage` + branch; batches, stock in, PO status; audited |
| `set_inventory_settings(tenant, stage, allow_negative)` | authenticated | `inventory.manage` + `settings.manage` |
| `report(tenant, kind, branch, from, to)` | authenticated | `reports.view` (+ `reports.financial` for `profit`); `basic_reports` for sales, `advanced_reports` for items/hours/staff/profit (hint `not_in_plan`); ≤ 366 days (`range_too_long`); branch must be the business's and visible to the caller |

| `assistant_begin(tenant)` → usage id | authenticated | `assistant.use`, plan `ai_assistant`, business switch on (hint `assistant_off`), 20/h per person and 200/day per business (hint `assistant_limit`) |
| `assistant_finish(usage, outcome, model, tokens…)` | authenticated | Only the caller's own pending row |
| `set_assistant_enabled(tenant, enabled)` | authenticated | `settings.manage`; hint `not_in_plan` |
| `record_support_decision(tenant, grant, decision)` | authenticated | Owner only; writes the business audit log |
| `stale_integration_secrets`, `rewrap_integration_secret` | service_role | Key rotation |

## Control-plane RPCs

| Function | Grant |
|---|---|
| `claim_provisioning_job(worker, lease)` | service_role |
| `cp_put_secret`, `cp_get_secret`, `cp_get_secret_v2` (ciphertext + key version) | service_role |
| `cp_stale_secrets(version, limit)`, `cp_rewrap_secret(id, old_version, ciphertext, new_version)` | service_role |
| `cp_request_support_access`, `cp_decide_support_access`, `cp_revoke_support_access`, `cp_active_support_grant` | service_role |
| `cp_rate_limit_hit(key, limit, window)` | service_role |
| `cp_run_billing(now)` | service_role |
| `cp_mark_invoice_paid(invoice, method, reference, actor, paid_at)` | service_role |
| `cp_void_invoice(invoice, reason, actor)` | service_role |
| `cp_change_plan(tenant, plan, cycle)` | service_role |
| `cp_claim_emails(limit)` | service_role |
