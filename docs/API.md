# HTTP endpoints and server actions

Most mutations are **Next.js server actions**. Each one re-authorizes the caller and
validates input with zod (`src/lib/validation/`).

## Route handlers

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET, POST | `/api/cron/provisioning` | `Authorization: Bearer $CRON_SECRET` | Runs due provisioning jobs (≈50 s budget). 404 in dedicated mode |
| GET | `/api/health` | none | Liveness: `{"status":"ok"}` |
| GET | `/api/health?deep=1` | none | Readiness: 200 / 503 with up/down per dependency, no internals |
| GET | `/t/<slug>/auth/confirm?token_hash&type` | one-time token | Verifies email OTP (invite/recovery), sets session, redirects |

## Server actions

| Action | File | Authorization |
|---|---|---|
| `registerTenant`, `checkSlugAvailable` | `app/register/actions.ts` | Public, rate-limited |
| `platformSignIn`, `platformSignOut` | `app/platform/auth-actions.ts` | Rate-limited; requires an active `platform_users` row |
| `approveTenant`, `rejectTenant`, `suspendTenant`, `reactivateTenant`, `retryProvisioning`, `runWorkerNow` | `app/platform/(console)/tenants/actions.ts` | super_admin / operations (per action) |
| `savePlan` | `app/platform/(console)/plans/actions.ts` | super_admin / billing, and RLS |
| `registerSharedDataPlane`, `setDataPlaneStatus` | `app/platform/(console)/infrastructure/actions.ts` | super_admin / operations |
| `tenantSignIn`, `tenantSignOut`, `requestPasswordReset`, `setPassword` | `app/t/[tenant]/auth-actions.ts` | Rate-limited; membership checked |
| `saveBusinessProfile` | `app/t/[tenant]/(app)/settings/actions.ts` | `settings.manage`, and RLS |

## Database RPCs (tenant data plane)

| Function | Grant | Notes |
|---|---|---|
| `transition_order(order_id, to, reason)` | authenticated | Per-target permission; cannot confirm |
| `bootstrap_tenant(...)`, `attach_tenant_owner`, `find_auth_user_id`, `sync_tenant_state` | service_role | Provisioning |
| `claim_outbox_events(limit, lease)` | service_role | Notification worker |

## Control-plane RPCs

| Function | Grant |
|---|---|
| `claim_provisioning_job(worker, lease)` | service_role |
| `cp_put_secret`, `cp_get_secret` | service_role |
| `cp_rate_limit_hit(key, limit, window)` | service_role |
