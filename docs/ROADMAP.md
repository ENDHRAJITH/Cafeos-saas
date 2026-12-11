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

- Public menu at `/order/<qr-token>`, served by server code (anon still has no table access).
- Cart and checkout built on the server-side `priceOrder`.
- Idempotent order creation RPC.
- Table sessions, customer phone capture and consent.

## Phase 4: payments (Razorpay)

- Server-created Razorpay orders.
- Signature verification **plus** a server fetch of payment status.
- Webhooks with dedupe (`payment_webhooks`), refunds and reconciliation.
- Requires: tenant Razorpay keys stored in `private.secrets` and a webhook secret.

## Phase 5: POS + kitchen display

- POS billing with split/cash/UPI payments and day close.
- KDS on Realtime `kitchen_tickets`: station filters, timers, ready/bump.
- Order-ready modes: counter screen, table delivery and WhatsApp.

## Phase 6: WhatsApp Cloud API

- Outbox worker, approved templates and delivery webhooks.
- Opt-in/opt-out through `customer_consents`.
- Requires: a Meta Business account, a WhatsApp phone number ID and a permanent token per
  tenant. Template approval happens outside the app.

## Phase 7: CRM, loyalty, coupons, reservations, feedback

## Phase 8: inventory, recipes, suppliers, purchasing, expenses (UI)

The schema and deduction logic already exist and are tested.

## Phase 9: reports, billing, platform analytics

- Sales, product mix, peak hours, food cost and staff reports from real data.
- Platform subscription invoices, usage snapshots and plan limits enforcement.
- Transactional email (Resend).

## Phase 10: AI assistant, hardening, scale

- AI assistant, with read-only tools scoped to the tenant's permissions.
- Load testing, pool rebalancing and tenant migration between tiers.

## Known limitations

- One Supabase Auth per data plane. The same email on two tenants in one pool is the same
  auth user (with separate memberships) and therefore the same password.
- Plan limits are enforced for branches, products, tables and staff. Other limits (orders, storage) are not.
- Product photo upload has not been run against real Supabase Storage.
- Plan downgrades do not remove existing rows above the new limit; they only block new ones.
- Vercel Cron's minimum interval depends on the Vercel plan.
