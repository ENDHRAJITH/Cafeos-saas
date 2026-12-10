# Environment variables

All variables are server-only and validated lazily by `src/lib/env.ts` with zod. A missing
or invalid value produces a clear error listing the variable names (never values).
See `.env.example`.

| Variable | Required | Notes |
|---|---|---|
| `APP_URL` | yes (prod) | Public base URL; used in auth email redirects |
| `PLATFORM_ROOT_DOMAIN` | yes (prod) | e.g. `cafeos.com`. Tenants get `<slug>.cafeos.com` |
| `CONTROL_PLANE_SUPABASE_URL` / `_ANON_KEY` / `_SERVICE_ROLE_KEY` | shared deployment | Control-plane project |
| `SECRETS_ENCRYPTION_KEY` | shared deployment | 32 bytes, base64 (`openssl rand -base64 32`). **Losing it makes stored data-plane keys unrecoverable.** Keep it in a secret manager with backup. |
| `SECRETS_KEY_VERSION` | no (1) | Bump when rotating |
| `CRON_SECRET` | yes | ≥ 24 chars. Vercel Cron sends it automatically if set in the project |
| `SUPABASE_MANAGEMENT_TOKEN`, `SUPABASE_ORG_ID` | Professional/Enterprise | Personal access token or OAuth token with project-create rights |
| `SUPABASE_DEFAULT_REGION` | no (`ap-south-1`) | Region for new dedicated projects |
| `SUPABASE_DB_PLAN` | no | Optional instance size |
| `VERCEL_TOKEN`, `VERCEL_TEAM_ID`, `VERCEL_GIT_REPO` | Enterprise | Token scoped to the team; repo `owner/name` connected to Vercel |
| `RESEND_API_KEY`, `EMAIL_FROM` | not used yet | Platform email (Phase 9). Auth emails are sent by Supabase today |
| `DEDICATED_TENANT_*`, `DEDICATED_DATA_PLANE_*` | Enterprise deployments only | Set by the provisioner on the tenant's own Vercel project. Turns on dedicated mode |

If provider variables are missing, a Professional/Enterprise job stops at its first provider
step with `provisioning_failed` and a message naming the missing variables. It never fakes
success. Once the variables are set, **Retry** in the console resumes from that step. Starter tenants only need
a shared data plane registered in **Platform → Infrastructure**.

Local development:

```bash
cp .env.example .env.local
```
