# Deployment and operations

## 1. Control plane

1. Create a Supabase project for the control plane.
2. Apply `supabase/control-plane/migrations/*.sql` in order, using the SQL editor or
   `psql "$DB_URL" -f <file>` for each file.
3. Create the first platform user:
   - In Supabase Auth, add a user with email and password.
   - Then insert the platform user row:

   ```sql
   insert into public.platform_users (id, email, full_name, role)
   select id, email, 'Founder', 'super_admin' from auth.users where email = 'you@example.com';
   ```

   Platform users must set up an authenticator app (TOTP) at their first sign-in. Under
   **Authentication → Sign In / Providers → Multi-Factor**, make sure TOTP is enabled (it is by
   default).

4. Set the plan prices in **Platform → Plans**. They are seeded at 0 and are never hardcoded.

## 2. Shared data plane (Starter tenants)

1. Create a Supabase project for the pool.
2. Apply `supabase/tenant/migrations/*.sql` in order.
3. Under Auth, set **Site URL** = `APP_URL`, and add redirect URLs `https://<APP_URL host>/t/**`
   and `https://*.<root domain>/**`.
4. Change the **email templates** so links come back to the app. The app sends
   `redirectTo = <APP_URL>/t/<slug>`, so a single template works for every tenant:
   - **Invite user**: `{{ .RedirectTo }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite`
   - **Reset password**: `{{ .RedirectTo }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery`
   - **Magic link**: `{{ .RedirectTo }}/auth/confirm?token_hash={{ .TokenHash }}&type=magiclink`
     (staff invites for people who already have a login on the same pool, and invite resends)
5. Configure custom SMTP for production. Supabase's built-in sender is heavily rate-limited.
6. Register the pool in **Platform → Infrastructure**. The app probes it before saving, and
   the service key is stored encrypted.

Dedicated projects get migrations from the provisioner. **Their email templates and redirect
URLs still need the same settings as step 4.** The Management API supports this, but
automating it is not done yet (ROADMAP).

## 2b. One Supabase project (interim, free-plan limit)

When only one Supabase project is available, the control plane and the shared pool can share it:

1. Apply the control plane into its own schema: `node scripts/control-plane-in-schema.mjs control > cp.sql`,
   then run `cp.sql`. The original migration files are unchanged.
2. Apply `supabase/tenant/migrations/*.sql` in order (they use `public`).
3. In **Project Settings → Data API → Exposed schemas**, add `control`.
4. Set `CONTROL_PLANE_DB_SCHEMA=control` in Vercel. Use the same project URL and keys for the control
   plane and for the pool registered in **Platform → Infrastructure**.

Trade-offs: platform staff and cafe staff share one Auth user pool and one session cookie (each side
still checks its own membership, and platform access still needs MFA), and one database outage takes
both down. To split later: create a control-plane project, apply the normal control-plane migrations,
copy the `control` rows over, and remove `CONTROL_PLANE_DB_SCHEMA`.

## 3. Vercel (shared deployment)

1. Import the repo. Set the env vars from `docs/ENVIRONMENT.md` (Production + Preview).
2. Domains:
   - Add `cafeos.com` and the wildcard `*.cafeos.com`.
   - The wildcard needs Vercel nameservers.
   - Custom tenant domains are added to this project.
3. `vercel.json` runs every cron job once a day, so it deploys on the Hobby (free) plan:
   - `/api/cron/billing` 01:17 UTC: billing run, plan sync to data planes, billing emails, usage snapshots.
   - `/api/cron/maintenance` 02:41 UTC: re-encrypts secrets still on an older key version.
   - `/api/cron/payments`, `/api/cron/notifications`, `/api/cron/provisioning` around 03:10 UTC as a fallback.
   Run these three more often with a scheduler: `provisioning` every 5 minutes (new cafes wait for it),
   `notifications` every minute (WhatsApp retries) and `payments` every 10 minutes (Cashfree re-checks,
   see PAYMENTS.md). Either use a free external scheduler such as cron-job.org sending
   `Authorization: Bearer $CRON_SECRET` (GET or POST), or, on Vercel Pro, change the schedules in
   `vercel.json` to `*/5 * * * *`, `* * * * *` and `*/10 * * * *`. Every job is safe to run more often.
4. Health checks:
   - `GET /api/health` is liveness.
   - `GET /api/health?deep=1` is readiness (checks the control-plane DB).

## 4. Enterprise deployments

The provisioner:

- creates a Vercel project from `VERCEL_GIT_REPO`;
- sets only `DEDICATED_*` variables, `APP_URL`, `PLATFORM_ROOT_DOMAIN` and a fresh `CRON_SECRET`;
- deploys and waits for READY;
- attaches `<slug>.<root>`.

That project holds no control-plane keys.

**Upgrades:** each dedicated project deploys from the same Git repo on push to the production
branch. Tenant DB migrations must be applied *before* the code that needs them (see 5).

## 5. Migrations for existing tenants

Tenant migrations must be backward compatible (expand → migrate → contract), because
pools and dedicated DBs are upgraded one by one.

- Shared pools and dedicated DBs record applied files in `cafeos_meta.schema_migrations`
  together with checksums.
- A rollout script (planned, ROADMAP) will iterate `data_planes` and apply pending files.
  Until then, apply them with `psql` per data plane in CI.
- Never edit an applied migration. The checksum check refuses to proceed.

## 6. Backups, restore, rollback

- Supabase daily backups cover every project. Enable PITR for Professional/Enterprise
  tenants (plan feature).
- Restoring one Starter tenant from a pool means restoring the pool into a scratch project
  and copying that `tenant_id`'s rows back. Composite FKs make the dependency order
  explicit. This is a manual runbook today.
- App rollback: use Vercel "Instant Rollback". DB migrations are forward-only, so ship
  fixes as new migrations.
- Losing `SECRETS_ENCRYPTION_KEY` makes stored data-plane keys unrecoverable. Keep it in two
  secret stores.

## 7. Running locally

```bash
npm install
```

```bash
cp .env.example .env.local
```

```bash
npm run dev
```

Tenant pages are at `http://localhost:3000/t/<slug>`, and subdomains also work as
`<slug>.localhost:3000`.

Checks:

```bash
npm test
```

```bash
PG_TEST_URL=postgresql://postgres@localhost:5432/postgres npm run test:sql
```

```bash
npm run typecheck && npm run lint && npm run build
```

## Go-live checklist (Supabase + Vercel)

1. **Control-plane Supabase project**: apply `supabase/control-plane/migrations/*.sql` in order.
   Create your login, insert it into `platform_users`, and check TOTP MFA is enabled.
2. **Shared data-plane Supabase project**: apply `supabase/tenant/migrations/*.sql` in order.
   Set the Site URL, redirect URLs and the 3 email templates (section 2), plus custom SMTP.
3. **Vercel**: import the repo and set:
   - `APP_URL`, `PLATFORM_ROOT_DOMAIN`
   - `CONTROL_PLANE_SUPABASE_URL`, `CONTROL_PLANE_SUPABASE_ANON_KEY`,
     `CONTROL_PLANE_SUPABASE_SERVICE_ROLE_KEY` (mark them **Sensitive**)
   - `SECRETS_ENCRYPTION_KEY` (`openssl rand -base64 32`; keep a backup copy in a password
     manager) and `SECRETS_KEY_VERSION=1`
   - `CRON_SECRET` (`openssl rand -hex 32`)
   - optional: `ANTHROPIC_API_KEY`, `CLOUDINARY_URL`, `RESEND_API_KEY` + `EMAIL_FROM`, and the
     Supabase/Vercel provisioning tokens for Professional/Enterprise plans.
   - Never set `*_API_BASE`, `*_ALLOW_TEST_API` or `WHATSAPP_GATEWAY_ALLOW_INSECURE`.
4. Deploy, open `/platform/login`, sign in and enrol MFA. Register the shared pool in
   **Platform → Infrastructure** and set plan prices in **Platform → Plans**.
5. Register a test cafe from `/register`, approve it, sign in as its owner and walk through
   the setup checklist on the Overview page.
6. Check `GET /api/health?deep=1`, and that the 5 crons show in Vercel → Settings → Cron Jobs.
7. Optional: run a short load test against a staging URL:
   `npm run load-test -- --url https://<staging>/order/<slug>/<qr-token> --concurrency 20 --duration 30`.
