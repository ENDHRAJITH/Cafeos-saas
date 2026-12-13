# CafeOS architecture

CafeOS is a multi-tenant SaaS for cafes and restaurants. One Next.js codebase serves
three infrastructure tiers. A **control plane** (one Supabase project) owns platform
data, and a **data plane** (Supabase projects) owns tenant business data.

## System overview

```mermaid
flowchart LR
  subgraph Browser
    C[Customer QR menu]
    S[Staff app / POS / KDS]
    P[Platform console]
  end
  subgraph Vercel["Shared Vercel deployment"]
    PX[proxy.ts<br/>host → tenant routing]
    APP[Next.js App Router<br/>server components + actions]
    CRON[/api/cron/provisioning/]
  end
  subgraph CP["Control plane (Supabase)"]
    CPDB[(tenants, plans, jobs,<br/>infrastructure, audit)]
    SEC[(private.secrets<br/>AES-256-GCM)]
  end
  subgraph DP["Data planes (Supabase)"]
    POOL[(Shared pool<br/>Starter tenants)]
    DED[(Dedicated DB<br/>per Professional tenant)]
  end
  subgraph ENT["Enterprise"]
    EV[Dedicated Vercel project] --> EDB[(Dedicated DB)]
  end
  C & S & P --> PX --> APP
  APP --> CPDB
  APP --> POOL & DED
  CRON --> CPDB
  CRON -- Supabase Management API --> DED
  CRON -- Vercel API --> EV
```

| Tier | App | Tenant data | Isolation mechanism |
|---|---|---|---|
| Starter (`shared`) | Shared deployment | Shared pool project | `tenant_id` on every row + RLS + composite FKs |
| Professional (`dedicated_db`) | Shared deployment | Own Supabase project | Separate database **and** the same RLS |
| Enterprise (`dedicated_deployment`) | Own Vercel project | Own Supabase project | Separate runtime, keys and database |

**Decision: one tenant schema for every tier.** Shared pools and dedicated databases run
the identical migrations in `supabase/tenant/migrations`, so code never branches on tier.
In a dedicated database `tenant_id` is constant, which costs little and lets a tenant
move between tiers by copying rows.

## Request flow

1. `src/proxy.ts` classifies the host (`src/domain/tenancy/host.ts`):
   - platform host (`cafeos.com`, `localhost`) → `/`, `/register`, `/platform/*`
   - `<slug>.<root>` or a verified custom domain → rewritten to `/t/<slug>/*`
   - a tenant host never serves `/platform`, `/register` or another tenant's `/t/<other>`
2. The proxy refreshes the Supabase session cookie for the project that owns the path
   (control plane for `/platform`, the tenant's data plane for `/t/<slug>`).
3. Pages call the Data Access Layer: `requirePlatformUser()` (`src/lib/auth/platform.ts`)
   or `requireStaff(slug, permission)` (`src/lib/auth/tenant.ts`). These validate the JWT with
   Supabase Auth, check tenant membership and status, and load permissions.
4. Queries run through the **user's session client**, so Postgres RLS enforces the same rules
   again. The service role is used only by provisioning, registration (rate-limited) and
   trusted server jobs.

Route protection in the proxy is a convenience only. Every server action re-authorizes,
and the database authorizes a third time.

## Tenant resolution

`src/lib/tenancy/resolve.ts` maps a slug or hostname to a `TenantContext`
(status, plan features, limits, data-plane URL and keys). It caches results for 30 seconds
per server instance, and `invalidateTenantCache()` is called after lifecycle changes.
The data-plane service key is decrypted from `private.secrets` only on the server.

In **dedicated mode** (`DEDICATED_TENANT_ID` set) the deployment serves one tenant from
env vars and holds no control-plane credentials. A compromised Enterprise deployment
therefore cannot read other tenants or the platform.

## Tenant lifecycle and provisioning

```mermaid
stateDiagram-v2
  [*] --> pending_approval: register
  pending_approval --> rejected: reject (reason)
  pending_approval --> provisioning: approve (job created)
  provisioning --> provisioning_failed
  provisioning_failed --> provisioning: retry (resumes)
  provisioning --> active
  active --> suspended: suspend (reason)
  suspended --> active: reactivate
  active --> read_only
  active --> closed
```

Provisioning (`src/lib/provisioning/`) is a durable, resumable job engine:

- The step plan is **frozen** into `provisioning_jobs.steps` when the job is created
  (`stepsFor(model)` in `plan.ts`).
- Each step is idempotent: it checks what already exists before creating anything,
  for example by looking up a project by name before creating it.
- Step outcomes:
  - `WaitError`: reschedule without counting a failure, e.g. while a DB is still booting.
  - `RetryableError`: exponential backoff until `max_attempts`.
  - `PermanentError`: the job fails and a human decides.
- Jobs are leased with `FOR UPDATE SKIP LOCKED`, so concurrent cron runs never double-execute.
- Every step writes `provisioning_job_events`, which the console shows as a timeline.
- `activate` verifies the result before marking the tenant active: migrations applied,
  bootstrap rows present, owner attached and deployment ready.

Steps per tier:

| Step | shared | dedicated_db | dedicated_deployment |
|---|:-:|:-:|:-:|
| allocate_shared_data_plane | ✓ | | |
| create_database_project / wait / store keys / run migrations | | ✓ | ✓ |
| bootstrap_tenant_data (roles, main branch, settings) | ✓ | ✓ | ✓ |
| create_owner_account (invite + attach as owner) | ✓ | ✓ | ✓ |
| create_deployment_project / deploy / wait / configure_domain | | | ✓ |
| create_subscription, activate | ✓ | ✓ | ✓ |

The worker runs from Vercel Cron (`/api/cron/provisioning`, every 5 minutes, Bearer
`CRON_SECRET`). It is also kicked with `after()` right after approval, and an operator
can trigger it from the console.

## Orders, payments and kitchen (schema ready, UI in later phases)

- Prices, discounts, tax and totals are always computed on the server
  (`src/domain/pricing/calculate.ts`), and a DB CHECK proves `total` is consistent.
- An order becomes `confirmed` **only** through payment verification or a cashier action.
  The public `transition_order` RPC can never reach `confirmed`.
- Payments: a row may be `captured` only with `verified_at` set. Webhooks are deduplicated
  by `(provider, event_id)`, and refunds can never exceed the captured amount (trigger).
- `kitchen_tickets` mirrors confirmed orders **without prices**, so Realtime for the KDS
  never leaks money data.
- Side effects such as WhatsApp go through a **transactional outbox** (`outbox_events`,
  written by trigger in the same transaction). A failed notification therefore never blocks
  or rolls back an order transition.

## Code layout

```
src/
  proxy.ts                 host routing, session refresh, security headers
  domain/                  pure logic, unit-tested: state machine, money, pricing, RBAC, plans, hosts
  lib/
    env.ts                 validated server env (lazy), dedicated-mode detection
    auth/                  DAL: platform users, tenant staff
    tenancy/               tenant resolution + cache, status sync to data plane
    supabase/              control-plane & data-plane clients
    crypto/                AES-GCM secrets + store
    provisioning/          engine, step plan, steps, provider adapters, migrations runner
    validation/            zod schemas
  app/
    page.tsx, register/    public marketing + registration
    platform/              Super Admin console
    t/[tenant]/            tenant auth + staff app
    api/                   cron worker, health
  components/ui/           design system (shadcn-style, hand-written)
supabase/
  control-plane/migrations
  tenant/migrations
tests/
  unit/                    vitest
  sql/                     Postgres suites (RLS, triggers, ledgers)
```

## Key decisions and trade-offs

| Decision | Why | Cost |
|---|---|---|
| Money in integer paise, rates in basis points | No float drift; DB and TS agree | Formatting needed at the edges |
| Ledgers (stock, loyalty, consents, audit) are append-only | Auditability, idempotent replays | Balances maintained by triggers |
| Writes to orders/payments only via RPC or service role | Browser can never set price/status | More server code |
| Composite FKs `(tenant_id, id)` | DB rejects cross-tenant references even with a bug in app code | Wider indexes |
| Secrets encrypted in app (AES-GCM, AAD = owner+name) | Works on any Postgres; a ciphertext moved to another row fails to decrypt | Key rotation is a re-encrypt job |
| Shadcn-style components written by hand | Registry not reachable from build env | Same API; regenerate later if wanted |

## Light and dark theme

- Colours are design tokens in `src/app/globals.css`. Dark ("night") mode only re-assigns those tokens on `html.dark`, so pages need no per-page dark styles.
- Use the semantic tokens for anything that must look different in dark mode: `bg-surface` (cards, panels, headers), `bg-primary` / `hover:bg-primary-hover` (solid primary buttons and selected chips), `bg-danger-solid` (solid destructive buttons, urgent badges), `bg-deep` (full-bleed brand backgrounds). `text-white` stays white in both themes, so it is safe on photos and on solid buttons.
- Areas that are dark by design (platform sidebar, sign-in brand panel, TV ready display) and paper-like areas (receipt, invoice) carry the `theme-fixed` class, which restores the light tokens inside them.
- The choice is Light, Dark or Auto (follows the device, e.g. scheduled night mode). It is stored per device in `localStorage` (`cafeos-theme`), never on the server: a cookie would make every page dynamic. A small script in the root layout `<head>` (`src/lib/theme.ts`) applies it before the first paint, so there is no white flash. Toggle: header icon on every surface; full picker under **Account → Appearance**.
- Printing always uses the light palette (the dark tokens are inside `@media screen`).
- For one-off tweaks, the `dark:` variant is available (`@custom-variant dark` in `globals.css`).
