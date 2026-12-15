# Environment variables

All variables are server-only and validated lazily by `src/lib/env.ts` with zod. A missing
or invalid value produces a clear error listing the variable names (never values).
See `.env.example`.

| Variable | Required | Notes |
|---|---|---|
| `APP_URL` | yes (prod) | Public base URL; used in auth email redirects |
| `PLATFORM_ROOT_DOMAIN` | yes (prod) | e.g. `cafeos.com`. Tenants get `<slug>.cafeos.com` |
| `CONTROL_PLANE_SUPABASE_URL` / `_ANON_KEY` / `_SERVICE_ROLE_KEY` | shared deployment | Control-plane project |
| `CONTROL_PLANE_DB_SCHEMA` | optional | Schema holding the control-plane tables. Default `public`. Set `control` only when the control plane shares one Supabase project with the shared pool (DEPLOYMENT.md, "One Supabase project") |
| `SECRETS_ENCRYPTION_KEY` | shared deployment; dedicated deployments that use the WhatsApp gateway | 32 bytes, base64 (`openssl rand -base64 32`). Encrypts data-plane keys and tenants' integration keys (WhatsApp gateway). **Losing it makes stored keys unrecoverable.** Keep it in a secret manager with backup. |
| `SECRETS_KEY_VERSION` | no (1) | Version of the current key. Bump when rotating |
| `SECRETS_PREVIOUS_KEYS` | only while rotating | Older keys still needed to decrypt, as `1:<base64>,2:<base64>`. See SECURITY.md → Secrets for the rotation steps; remove the old key after `/api/cron/maintenance` reports no failures |
| `ANTHROPIC_API_KEY` | for the AI assistant | Claude API key from console.anthropic.com (server only). Without it the assistant page says "not set up" and nothing is sent anywhere |
| `ASSISTANT_MODEL` | no (`claude-opus-5-5`) | Claude model id for the assistant |
| `ASSISTANT_API_BASE`, `ASSISTANT_ALLOW_TEST_API` | no | **Testing only**: point the assistant at a local stub. Ignored in production unless `ASSISTANT_ALLOW_TEST_API=true`; never set them in production |
| `CASHFREE_SANDBOX_API_URL` | no | **Testing only**: sends *sandbox* Cashfree API calls to a local stand-in. Production-mode calls always go to api.cashfree.com. Never set it in production |
| `RAZORPAY_TEST_API_URL` | no | **Testing only**: sends Razorpay calls made with `rzp_test_` keys to a local stand-in. Live keys always go to api.razorpay.com. Never set it in production |
| `CRON_SECRET` | yes | ≥ 24 chars. Vercel Cron sends it automatically if set in the project |
| `WHATSAPP_GATEWAY_ALLOW_INSECURE` | no | `true` lets a production build call an `http://` or local/IP gateway URL. **Local testing only**; never set it in production (it removes the SSRF guard) |
| `CLOUDINARY_URL` | no | `cloudinary://<api key>:<api secret>@<cloud name>` from the Cloudinary dashboard. Server only. When set, menu photos go to Cloudinary; when empty they go to Supabase Storage |
| `CLOUDINARY_API_BASE`, `CLOUDINARY_ALLOW_TEST_API` | no | **Testing only**: point uploads at a local stub. Ignored in production builds unless `CLOUDINARY_ALLOW_TEST_API=true`; never set them in production |
| `SUPABASE_MANAGEMENT_TOKEN`, `SUPABASE_ORG_ID` | Professional/Enterprise | Personal access token or OAuth token with project-create rights |
| `SUPABASE_DEFAULT_REGION` | no (`ap-south-1`) | Region for new dedicated projects |
| `SUPABASE_DB_PLAN` | no | Optional instance size |
| `VERCEL_TOKEN`, `VERCEL_TEAM_ID`, `VERCEL_GIT_REPO` | Enterprise | Token scoped to the team; repo `owner/name` connected to Vercel |
| `RESEND_API_KEY`, `EMAIL_FROM` | for billing emails | Resend API key (server only) and a sender on a domain verified in Resend, e.g. `CafeOS Billing <billing@cafeos.com>`. Without them billing emails are marked skipped. Auth emails are still sent by Supabase |
| `RESEND_API_BASE`, `RESEND_ALLOW_TEST_API` | no | **Testing only**: point email at a local stub. Ignored in production unless `RESEND_ALLOW_TEST_API=true`; never set them in production |
| `DEDICATED_TENANT_*`, `DEDICATED_DATA_PLANE_*` | Enterprise deployments only | Set by the provisioner on the tenant's own Vercel project. Turns on dedicated mode |

If provider variables are missing, a Professional/Enterprise job stops at its first provider
step with `provisioning_failed` and a message naming the missing variables. It never fakes
success. Once the variables are set, **Retry** in the console resumes from that step. Starter tenants only need
a shared data plane registered in **Platform → Infrastructure**.

Local development:

```bash
cp .env.example .env.local
```
