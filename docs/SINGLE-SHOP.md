# Single-shop deployments (one business per install)

PDF guides: [new client setup](CafeOS-Single-Shop-Setup.pdf), [database access and running locally](CafeOS-Database-Local-Setup.pdf).

A single-shop install runs CafeOS for **one business** with any number of
branches. There is no platform admin, no plans, no CafeOS billing and no sign-up
page. Each client gets their own:

- **Supabase project**, which holds only that shop's data and logins
- **Vercel project**, which runs the same code from this repository

Do **not** copy the code for each client. Every client's Vercel project builds
from this one repository. The shop's name, logo and colour are kept in its
database and set from the app (Settings > Business profile > Branding). A fix
pushed to `main` then reaches every client on the next deploy.

The multi-tenant platform (docs/DEPLOYMENT.md) still works from the same code.
Single-shop mode is switched on by the `DEDICATED_TENANT_*` environment
variables.

## What changes in single-shop mode

| | Platform (SaaS) | Single shop |
|---|---|---|
| Businesses per install | many | one |
| `/platform`, `/register` | super admin, sign-up | not found (404) |
| Plans and limits | from the subscription | every feature on, no limits (branches, staff, items, tables) |
| Settings > Plan & billing | shown | hidden |
| Address | `/t/<slug>` or a subdomain | the site root, e.g. `https://mocha-cafe.vercel.app` |
| Branding | default | the shop's logo and colour on the customer menu and staff app |

## Free plans: what to know first

- **Vercel Hobby** is free for personal, **non-commercial** use (Vercel's terms).
  An install you are paid for should be on Vercel **Pro**, or in the client's own
  Vercel account. Hobby cron jobs run at most once a day (see Scheduled jobs).
- **Supabase Free**:
  - 500 MB database and 1 GB file storage per project;
  - 2 free projects per organisation;
  - projects pause after 7 days with no activity;
  - **no backups** (see Daily backups);
  - the built-in email reaches only your own team's addresses until you set up
    custom SMTP (see step 2).

  Create each client's project in **the client's own Supabase account**, or a
  separate organisation per client, so the 2-project limit does not stop you and
  the client owns their data.

## New client in about 30 minutes

You need Git, Node.js 20 or newer, and a clone of this repository with
`npm ci` run once.

### 1. Supabase project

1. Create a project at supabase.com:
   - region: Mumbai (`ap-south-1`) for Indian shops;
   - save the database password.
2. **Connect** (top bar) > **Session pooler**: copy the connection string and
   put the password in it.
3. **Project Settings > API Keys**: note the Project URL, the `anon` key and the
   `service_role` key. Use the Legacy API keys tab if your project shows both.

### 2. Supabase sign-in settings

1. **Authentication > Sign In / Providers**: turn **Allow new users to sign up**
   off. Owners and staff join only by invitation.
2. **Authentication > URL Configuration**:
   - Site URL: `https://<project>.vercel.app`
   - Redirect URLs: add `https://<project>.vercel.app/**`
3. **Authentication > Emails > Templates**: change the link in these two templates:
   - **Invite user**: `{{ .RedirectTo }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite`
   - **Reset password**: `{{ .RedirectTo }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery`
4. Email delivery:
   - Recommended: set up custom SMTP under **Authentication > Emails > SMTP
     Settings**. Free options: Resend, Brevo.
   - Without SMTP: run setup with `SHOP_INVITE=link` and send the owner the
     printed link yourself (for example on WhatsApp).
   - Staff invitations and password resets also need SMTP.

### 3. Vercel project

1. Vercel > **Add New > Project** > import this repository.
2. Name the project after the shop, e.g. `mocha-cafe`. The address becomes
   `https://mocha-cafe.vercel.app`.
3. The first deploy may fail without settings. That is fine: you add them in step 5.

### 4. Run the setup script

**No computer setup? Use the SQL Editor instead** (picture: [supabase-sql-steps.png](supabase-sql-steps.png)):

1. Supabase > SQL Editor > New query > paste all of `supabase/single-shop/1-install-or-update.sql` > Run.
2. Authentication > Users > Add user > Create new user: the owner's email and a password, tick Auto Confirm User.
3. Change the values at the top of `supabase/single-shop/2-create-shop.sql`, paste it in a new query, Run.
   It shows `DEDICATED_TENANT_ID`, `_SLUG` and `_NAME` for step 5.
4. For step 5, make `CRON_SECRET` and `SECRETS_ENCRYPTION_KEY` yourself: `openssl rand -base64 32`, once each.

For updates, paste the new `1-install-or-update.sql` the same way: parts already installed are skipped.
If it stops with "CafeOS is already installed in this database, but without the records this file needs"
(the migration files were pasted one by one), run `supabase/single-shop/mark-existing-install.sql` once,
then updates work as above. It changes no data.

**Razorpay + OpenWA update (December 2026):** `supabase/single-shop/update-razorpay-openwa.sql` holds only
the two new parts (Razorpay payments, OpenWA WhatsApp). For a hand-installed database: run
`mark-existing-install.sql` once, then this file. For a database set up with file 1: just run this file
(or the new file 1; both skip what is already there).
`npm run build:sql` regenerates these files from `supabase/tenant/migrations` (a unit test checks they are current).

**Or, with the repository on your computer:**


Create a file named `mocha-cafe.shop.env` in the repository folder. Git ignores
`*.shop.env`. Never commit or share it:

```
SHOP_DB_URL=postgresql://postgres.<ref>:<password>@aws-0-ap-south-1.pooler.supabase.com:5432/postgres
SHOP_SUPABASE_URL=https://<ref>.supabase.co
SHOP_SERVICE_ROLE_KEY=<service_role key>
SHOP_NAME=Mocha Cafe
SHOP_SLUG=mocha-cafe
SHOP_APP_URL=https://mocha-cafe.vercel.app
OWNER_EMAIL=owner@example.com
OWNER_NAME=Owner's full name
```

Then run:

```bash
node --env-file=mocha-cafe.shop.env scripts/setup-shop.mjs
```

The script:

1. creates the tables;
2. creates the shop with every feature and no limits;
3. invites the owner;
4. prints the Vercel settings.

You can run it again safely. Run `npm run setup-shop` instead to be asked for
each value.

Options:

- `SHOP_INVITE=link`: prints the owner's invite link instead of emailing it.
- `SHOP_CURRENCY`, `SHOP_TIMEZONE`, `SHOP_COUNTRY`: defaults are `INR`,
  `Asia/Kolkata`, `IN`.
- `SHOP_DB_CA_FILE`: path to Supabase's SSL certificate (Database > SSL
  Configuration), used to verify the database server.

### 5. Vercel settings

1. Vercel project > **Settings > Environment Variables** (Production): add each
   line the script printed.
2. Fill in the anon key and the service_role key from step 1.
3. Mark `DEDICATED_DATA_PLANE_SERVICE_ROLE_KEY`, `CRON_SECRET` and
   `SECRETS_ENCRYPTION_KEY` as **Sensitive**.
4. Keep a private copy of `SECRETS_ENCRYPTION_KEY`. Without it, saved WhatsApp
   and payment keys cannot be read.
5. **Deployments** > the latest one > **Redeploy**.
6. Open `https://<project>.vercel.app/api/health`. It should report `ok`.

### 6. Scheduled jobs

`vercel.json` runs every job once a day, which is all the Hobby plan allows.
For faster retries, add free jobs at cron-job.org:

1. Create the jobs in this table:

   | URL | Every |
   |---|---|
   | `https://<project>.vercel.app/api/cron/notifications` | 1 minute (WhatsApp retries) |
   | `https://<project>.vercel.app/api/cron/payments` | 10 minutes (Razorpay / Cashfree re-checks) |

2. In each job's **Advanced > Headers**, add `Authorization` = `Bearer <CRON_SECRET>`.

WhatsApp messages are also sent right after each order change, and Cashfree
confirms payments by webhook. The jobs only retry what failed.

### 7. Hand over to the owner

1. The owner opens the invite, sets a password and signs in at the site address.
2. **Settings > Business profile > Branding**: upload the logo and pick the
   brand colour.
   - Dark colours only: buttons use white text.
   - Fill in the business details, tax and receipt footer.
3. **Branches**: add every branch. There is no limit.
4. Then set up Menu, Tables & QR (print the QR sheet), Staff (invite staff)
   and Payments (UPI, Razorpay or Cashfree).
5. Place a test QR order from a phone.

## Daily backups

Supabase Free keeps no backups. Use the GitHub workflow in
`deploy/backup-repo/.github/workflows/backup-shops.yml`:

1. Create a new **private** GitHub repository, for example `shop-backups`.
   - Do not use this code repository: anyone who can push a workflow to a
     repository can read its secrets.
2. Copy the workflow file into it, at the same path.
3. Add two repository secrets (Settings > Secrets and variables > Actions):

   **`SHOP_DB_URLS`**: one line per shop, in this format:

   ```
   mocha-cafe=postgresql://postgres.<ref>:<password>@aws-0-ap-south-1.pooler.supabase.com:5432/postgres
   chai-point=postgresql://...
   ```

   **`BACKUP_PASSPHRASE`**: a long random passphrase. Keep a copy in your
   password manager: the backups cannot be opened without it.
4. **Actions > Backup shops > Run workflow** once to test it.

The workflow then runs daily at about 02:53 India time. It keeps 30 days of
encrypted backups as workflow artifacts.

A backup holds the shop's data and logins. It does not hold uploaded images
(Supabase Storage). Use Cloudinary (`CLOUDINARY_URL`) if images must survive
losing the project.

To back up by hand from your computer (needs `pg_dump` 17):

```bash
SHOP_DB_URL='postgresql://...' SHOP_BACKUP_NAME=mocha-cafe scripts/backup-shop.sh
```

### Restore

1. Decrypt the backup:

   ```bash
   gpg --decrypt mocha-cafe-<time>.sql.gz.gpg > mocha-cafe.sql.gz
   ```

2. If the project is lost, create a new Supabase project and repeat steps 1–2.
   Then create its tables at the same CafeOS version as the backup:

   ```bash
   SHOP_MIGRATIONS_ONLY=1 node --env-file=mocha-cafe.shop.env scripts/setup-shop.mjs
   ```

3. Restore. This **replaces** all shop data and logins in the target database:

   ```bash
   SHOP_DB_URL='postgresql://...' scripts/restore-shop.sh mocha-cafe.sql.gz
   ```

4. Point the Vercel settings at the new project if it changed:
   - `DEDICATED_DATA_PLANE_URL`
   - the anon key
   - the service_role key

   Then redeploy. `DEDICATED_TENANT_ID` stays the same: it is in the backup.

The restore stops without changing anything if the backup and the database are
at different CafeOS versions.

## Updating clients

Every client's Vercel project redeploys when `main` changes. When an update adds
a file under `supabase/tenant/migrations`, update each client's database
**before** pushing the code that needs it:

```bash
SHOP_MIGRATIONS_ONLY=1 node --env-file=mocha-cafe.shop.env scripts/setup-shop.mjs
```

The live site keeps running on the older code until the new deploy finishes,
so apply the migrations first, then push. To hold a client on an older version, turn off automatic deploys for
that Vercel project (Settings > Git).

## Custom domain (optional)

1. Add the client's domain in the Vercel project (Settings > Domains).
2. Set `APP_URL` to it.
3. Update the Supabase Site URL and Redirect URLs (step 2).
