-- =============================================================================
-- CafeOS CONTROL PLANE (master Supabase project)
--
-- Holds tenants, plans, subscriptions, infrastructure mapping, provisioning
-- jobs and platform audit. Contains NO tenant business data (orders, customers…).
-- Secrets (data-plane service keys, provider tokens, tenant integration
-- credentials) live encrypted in private.secrets, which is not exposed over the
-- REST API and has no RLS policies for API roles.
-- =============================================================================

create extension if not exists pgcrypto;
create extension if not exists citext;

create schema if not exists cp;      -- helper functions
create schema if not exists private; -- never exposed through PostgREST

create or replace function cp.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;

create or replace function cp.prevent_mutation() returns trigger language plpgsql as $$
begin raise exception '%.% is append-only', tg_table_schema, tg_table_name; end $$;

-- -----------------------------------------------------------------------------
-- Platform staff (SaaS company employees). id = auth.users.id of the master project.
-- -----------------------------------------------------------------------------
create type public.platform_role as enum ('super_admin', 'platform_admin', 'support', 'billing');

create table public.platform_users (
  id          uuid primary key references auth.users(id) on delete cascade,
  email       citext not null unique,
  full_name   text,
  role        public.platform_role not null,
  is_active   boolean not null default true,
  mfa_required boolean not null default false,  -- enforcement lands with MFA enrolment UI (see docs/ROADMAP.md)
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create trigger platform_users_touch before update on public.platform_users
  for each row execute function cp.touch_updated_at();

create or replace function cp.platform_role() returns public.platform_role
language sql stable security definer set search_path = public, pg_temp as $$
  select role from public.platform_users where id = auth.uid() and is_active
$$;

create or replace function cp.has_platform_role(variadic p_roles public.platform_role[]) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(cp.platform_role() = any (p_roles), false)
$$;

-- -----------------------------------------------------------------------------
-- Subscription plans (prices/limits/features are data, never hard-coded)
-- -----------------------------------------------------------------------------
create type public.plan_tier as enum ('starter', 'professional', 'enterprise');
create type public.infrastructure_model as enum ('shared', 'dedicated_db', 'dedicated_deployment');

create table public.subscription_plans (
  id                    uuid primary key default gen_random_uuid(),
  code                  text not null unique check (code ~ '^[a-z0-9_-]{2,40}$'),
  name                  text not null,
  description           text,
  tier                  public.plan_tier not null,
  infrastructure_model  public.infrastructure_model not null,
  currency              text not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  price_monthly_minor   bigint check (price_monthly_minor is null or price_monthly_minor >= 0),
  price_annual_minor    bigint check (price_annual_minor is null or price_annual_minor >= 0),
  trial_days            integer not null default 14 check (trial_days between 0 and 90),
  grace_period_days     integer not null default 7 check (grace_period_days between 0 and 60),
  features              text[] not null default '{}',     -- feature keys, see src/domain/plans/features.ts
  limits                jsonb not null default '{}'::jsonb, -- {"branches":1,"staff":5,"products":200,"monthly_orders":3000}
  is_public             boolean not null default true,
  is_active             boolean not null default true,
  sort_order            integer not null default 0,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  check (price_monthly_minor is not null or price_annual_minor is not null)
);
create trigger subscription_plans_touch before update on public.subscription_plans
  for each row execute function cp.touch_updated_at();

-- -----------------------------------------------------------------------------
-- Data planes: Supabase projects that host tenant data.
-- kind = 'shared' pools host many Starter tenants; 'dedicated' hosts exactly one.
-- -----------------------------------------------------------------------------
create table public.data_planes (
  id                 uuid primary key default gen_random_uuid(),
  name               text not null unique,
  kind               text not null check (kind in ('shared', 'dedicated')),
  provider           text not null default 'supabase',
  project_ref        text unique,
  api_url            text not null check (api_url ~ '^https?://'),
  anon_key           text not null,            -- public by design (RLS protects data)
  service_key_secret_id uuid,                  -- -> private.secrets
  db_url_secret_id   uuid,                     -- -> private.secrets (for migrations)
  region             text,
  status             text not null default 'active' check (status in ('provisioning', 'active', 'draining', 'disabled', 'failed')),
  max_tenants        integer check (max_tenants is null or max_tenants > 0),
  schema_version     text,                     -- latest tenant migration applied
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create trigger data_planes_touch before update on public.data_planes
  for each row execute function cp.touch_updated_at();

-- -----------------------------------------------------------------------------
-- Tenants
-- -----------------------------------------------------------------------------
create type public.tenant_lifecycle as enum (
  'pending_approval', 'approved', 'provisioning', 'active', 'suspended', 'rejected', 'provisioning_failed', 'cancelled'
);

create table public.tenants (
  id                 uuid primary key default gen_random_uuid(),
  slug               text not null unique check (slug ~ '^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$'),
  display_name       text not null check (length(display_name) between 2 and 120),
  business_type      text not null default 'cafe' check (business_type in ('cafe', 'restaurant', 'bakery', 'juice_shop', 'cloud_kitchen', 'food_truck', 'other')),
  status             public.tenant_lifecycle not null default 'pending_approval',
  owner_name         text not null,
  owner_email        citext not null,
  owner_phone        text check (owner_phone is null or owner_phone ~ '^\+[1-9][0-9]{6,14}$'),
  city               text,
  country            text not null default 'IN' check (country ~ '^[A-Z]{2}$'),
  timezone           text not null default 'Asia/Kolkata',
  currency           text not null default 'INR',
  requested_plan_id  uuid references public.subscription_plans(id),
  requested_billing_cycle text not null default 'monthly' check (requested_billing_cycle in ('monthly', 'annual')),
  registration_meta  jsonb not null default '{}'::jsonb,  -- ip, user agent, referral, consent text version
  reviewed_by        uuid references public.platform_users(id),
  reviewed_at        timestamptz,
  rejection_reason   text,
  suspended_reason   text,
  activated_at       timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  deleted_at         timestamptz,
  check (status <> 'rejected' or rejection_reason is not null),
  check (status <> 'suspended' or suspended_reason is not null)
);
create index tenants_status on public.tenants (status, created_at desc);
create index tenants_owner_email on public.tenants (owner_email);
create trigger tenants_touch before update on public.tenants
  for each row execute function cp.touch_updated_at();

-- Reserved slugs that would collide with platform routes.
create table public.reserved_slugs (slug text primary key);
insert into public.reserved_slugs (slug) values
  ('admin'), ('api'), ('app'), ('auth'), ('login'), ('logout'), ('register'), ('signup'), ('order'), ('www'),
  ('static'), ('assets'), ('dashboard'), ('platform'), ('support'), ('help'), ('status'), ('billing'),
  ('cafeos'), ('kitchen'), ('pos'), ('settings'), ('docs'), ('blog'), ('mail'), ('cdn');

create or replace function cp.tenants_slug_guard() returns trigger language plpgsql as $$
begin
  if exists (select 1 from public.reserved_slugs where slug = new.slug) then
    raise exception 'slug "%" is reserved', new.slug using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger tenants_slug_guard before insert or update of slug on public.tenants
  for each row execute function cp.tenants_slug_guard();

create table public.tenant_domains (
  id                   uuid primary key default gen_random_uuid(),
  tenant_id            uuid not null references public.tenants(id) on delete cascade,
  hostname             citext not null unique check (hostname ~ '^[a-z0-9.-]+\.[a-z]{2,}$'),
  kind                 text not null check (kind in ('platform_subdomain', 'custom')),
  is_primary           boolean not null default false,
  verification_status  text not null default 'pending' check (verification_status in ('pending', 'verified', 'failed', 'removed')),
  verification_data    jsonb not null default '{}'::jsonb,   -- DNS records the customer must add
  verified_at          timestamptz,
  created_at           timestamptz not null default now()
);
create unique index tenant_domains_one_primary on public.tenant_domains (tenant_id) where is_primary;

create table public.tenant_infrastructure (
  tenant_id        uuid primary key references public.tenants(id) on delete cascade,
  model            public.infrastructure_model not null,
  data_plane_id    uuid references public.data_planes(id),
  deployment_id    uuid,
  status           text not null default 'pending' check (status in ('pending', 'provisioning', 'ready', 'migrating', 'failed', 'decommissioned')),
  schema_version   text,
  provisioned_at   timestamptz,
  updated_at       timestamptz not null default now()
);
create index tenant_infrastructure_plane on public.tenant_infrastructure (data_plane_id);
create trigger tenant_infrastructure_touch before update on public.tenant_infrastructure
  for each row execute function cp.touch_updated_at();

create table public.tenant_deployments (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  provider         text not null default 'vercel',
  provider_project_id text,
  project_name     text,
  provider_deployment_id text,
  url              text,
  git_ref          text,
  status           text not null default 'pending' check (status in ('pending', 'building', 'ready', 'error', 'cancelled', 'removed')),
  last_error       text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create trigger tenant_deployments_touch before update on public.tenant_deployments
  for each row execute function cp.touch_updated_at();
alter table public.tenant_infrastructure
  add constraint tenant_infrastructure_deployment_fk foreign key (deployment_id) references public.tenant_deployments(id);

-- -----------------------------------------------------------------------------
-- Subscriptions & platform billing
-- -----------------------------------------------------------------------------
create type public.subscription_status as enum ('trialing', 'active', 'past_due', 'grace', 'suspended', 'cancelled', 'expired');

create table public.tenant_subscriptions (
  id                    uuid primary key default gen_random_uuid(),
  tenant_id             uuid not null references public.tenants(id) on delete cascade,
  plan_id               uuid not null references public.subscription_plans(id),
  status                public.subscription_status not null,
  billing_cycle         text not null check (billing_cycle in ('monthly', 'annual')),
  price_minor           bigint not null check (price_minor >= 0),   -- snapshot at purchase
  currency              text not null,
  trial_ends_at         timestamptz,
  current_period_start  timestamptz not null,
  current_period_end    timestamptz not null,
  grace_ends_at         timestamptz,
  cancel_at_period_end  boolean not null default false,
  cancelled_at          timestamptz,
  external_ref          text,              -- payment provider subscription id
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  check (current_period_end > current_period_start)
);
-- At most one live subscription per tenant.
create unique index tenant_subscriptions_one_live on public.tenant_subscriptions (tenant_id)
  where status in ('trialing', 'active', 'past_due', 'grace');
create trigger tenant_subscriptions_touch before update on public.tenant_subscriptions
  for each row execute function cp.touch_updated_at();

create table public.platform_invoices (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id),
  subscription_id  uuid references public.tenant_subscriptions(id),
  number           text not null unique,
  status           text not null default 'open' check (status in ('draft', 'open', 'paid', 'void', 'uncollectible')),
  subtotal_minor   bigint not null check (subtotal_minor >= 0),
  tax_minor        bigint not null default 0 check (tax_minor >= 0),
  total_minor      bigint not null check (total_minor >= 0),
  currency         text not null,
  period_start     timestamptz,
  period_end       timestamptz,
  due_at           timestamptz,
  paid_at          timestamptz,
  external_ref     text,
  created_at       timestamptz not null default now(),
  check (total_minor = subtotal_minor + tax_minor)
);
create index platform_invoices_tenant on public.platform_invoices (tenant_id, created_at desc);

create table public.usage_snapshots (
  tenant_id          uuid not null references public.tenants(id) on delete cascade,
  period             date not null,             -- first day of month
  orders_count       integer not null default 0,
  staff_count        integer not null default 0,
  branches_count     integer not null default 0,
  products_count     integer not null default 0,
  whatsapp_messages  integer not null default 0,
  storage_bytes      bigint not null default 0,
  captured_at        timestamptz not null default now(),
  primary key (tenant_id, period)
);

-- -----------------------------------------------------------------------------
-- Integrations registry (non-secret config only; secrets in private.secrets)
-- -----------------------------------------------------------------------------
create table public.tenant_integrations (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  provider         text not null check (provider in ('razorpay', 'whatsapp_cloud', 'chatwoot', 'n8n', 'resend')),
  status           text not null default 'not_configured' check (status in ('not_configured', 'pending_verification', 'active', 'error', 'disabled')),
  config           jsonb not null default '{}'::jsonb,   -- e.g. {"key_id":"rzp_live_…","phone_number_id":"…"}
  secret_id        uuid,
  last_verified_at timestamptz,
  last_error       text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (tenant_id, provider)
);
create trigger tenant_integrations_touch before update on public.tenant_integrations
  for each row execute function cp.touch_updated_at();

-- -----------------------------------------------------------------------------
-- Encrypted secrets. Ciphertext is AES-256-GCM produced by the application with
-- a key from SECRETS_ENCRYPTION_KEY (or a KMS); the database never sees plaintext.
-- -----------------------------------------------------------------------------
create table private.secrets (
  id            uuid primary key default gen_random_uuid(),
  owner_type    text not null check (owner_type in ('data_plane', 'tenant_integration', 'platform')),
  owner_id      uuid,
  name          text not null,
  ciphertext    text not null,     -- base64(iv || authTag || ciphertext)
  key_version   integer not null default 1,
  created_at    timestamptz not null default now(),
  rotated_at    timestamptz,
  unique nulls not distinct (owner_type, owner_id, name)
);
revoke all on schema private from public, anon, authenticated;
revoke all on all tables in schema private from public, anon, authenticated;
grant usage on schema private to service_role;
grant all on all tables in schema private to service_role;

alter table public.data_planes
  add constraint data_planes_service_secret_fk foreign key (service_key_secret_id) references private.secrets(id),
  add constraint data_planes_db_secret_fk foreign key (db_url_secret_id) references private.secrets(id);
alter table public.tenant_integrations
  add constraint tenant_integrations_secret_fk foreign key (secret_id) references private.secrets(id);

-- -----------------------------------------------------------------------------
-- Provisioning jobs (asynchronous, resumable, retryable)
-- -----------------------------------------------------------------------------
create type public.provisioning_status as enum (
  'pending', 'in_progress', 'database_created', 'migrations_completed', 'deployment_completed', 'active', 'failed'
);

create table public.provisioning_jobs (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  kind             text not null default 'provision' check (kind in ('provision', 'upgrade', 'deprovision', 'resync')),
  target_model     public.infrastructure_model not null,
  status           public.provisioning_status not null default 'pending',
  steps            text[] not null,                 -- ordered plan, fixed at creation
  completed_steps  text[] not null default '{}',
  current_step     text,
  state            jsonb not null default '{}'::jsonb,  -- outputs of completed steps (project ref, ids…)
  attempts         integer not null default 0,
  max_attempts     integer not null default 8,
  next_run_at      timestamptz not null default now(),
  locked_by        text,
  locked_until     timestamptz,
  last_error       text,
  created_by       uuid references public.platform_users(id),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  finished_at      timestamptz
);
-- One in-flight job per tenant.
create unique index provisioning_jobs_one_open on public.provisioning_jobs (tenant_id)
  where status not in ('active', 'failed');
create index provisioning_jobs_due on public.provisioning_jobs (next_run_at)
  where status not in ('active', 'failed');
create trigger provisioning_jobs_touch before update on public.provisioning_jobs
  for each row execute function cp.touch_updated_at();

create table public.provisioning_job_events (
  id          bigint generated always as identity primary key,
  job_id      uuid not null references public.provisioning_jobs(id) on delete cascade,
  step        text,
  level       text not null check (level in ('info', 'warn', 'error')),
  message     text not null,
  data        jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
create index provisioning_job_events_job on public.provisioning_job_events (job_id, id);

-- Lease one due job. SKIP LOCKED makes concurrent workers safe; an expired
-- lease (crashed worker) makes the job claimable again. `attempts` counts
-- failures only (the engine increments it), so polling a slow provider does
-- not exhaust the retry budget.
create or replace function public.claim_provisioning_job(p_worker text, p_lease_seconds integer default 120)
returns setof public.provisioning_jobs
language sql security definer set search_path = public, pg_temp as $$
  update public.provisioning_jobs j
     set locked_by = p_worker,
         locked_until = now() + make_interval(secs => p_lease_seconds),
         status = case when status = 'pending' then 'in_progress'::public.provisioning_status else status end
   where j.id = (
     select id from public.provisioning_jobs
      where status not in ('active', 'failed')
        and next_run_at <= now()
        and (locked_until is null or locked_until < now())
      order by next_run_at
      limit 1
      for update skip locked)
  returning j.*;
$$;

-- -----------------------------------------------------------------------------
-- Time-limited, audited support access to a tenant
-- -----------------------------------------------------------------------------
create table public.support_access_grants (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  platform_user_id uuid not null references public.platform_users(id),
  reason          text not null check (length(reason) >= 10),
  scopes          text[] not null default '{read}',
  approved_by_tenant boolean not null default false,  -- owner consent captured
  starts_at       timestamptz not null default now(),
  expires_at      timestamptz not null,
  revoked_at      timestamptz,
  created_by      uuid not null references public.platform_users(id),
  created_at      timestamptz not null default now(),
  check (expires_at > starts_at and expires_at <= starts_at + interval '24 hours')
);
create index support_access_active on public.support_access_grants (tenant_id, platform_user_id, expires_at)
  where revoked_at is null;

-- -----------------------------------------------------------------------------
-- Platform audit log (append-only)
-- -----------------------------------------------------------------------------
create table public.platform_audit_logs (
  id           bigint generated always as identity primary key,
  actor_id     uuid,
  actor_type   text not null check (actor_type in ('platform_user', 'tenant_owner', 'system', 'webhook', 'anonymous')),
  action       text not null,              -- 'tenant.approve', 'plan.update', 'support.grant'
  target_type  text,
  target_id    text,
  tenant_id    uuid references public.tenants(id),
  ip_address   inet,
  user_agent   text,
  metadata     jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now()
);
create index platform_audit_logs_time on public.platform_audit_logs (created_at desc);
create index platform_audit_logs_tenant on public.platform_audit_logs (tenant_id, created_at desc);
create trigger platform_audit_logs_append_only before update or delete on public.platform_audit_logs
  for each row execute function cp.prevent_mutation();

-- -----------------------------------------------------------------------------
-- RLS. The control plane is accessed by platform staff (authenticated) and by
-- the server (service role). Tenant owners never query it directly.
-- -----------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['platform_users', 'subscription_plans', 'data_planes', 'tenants', 'tenant_domains',
    'tenant_infrastructure', 'tenant_deployments', 'tenant_subscriptions', 'platform_invoices', 'usage_snapshots',
    'tenant_integrations', 'provisioning_jobs', 'provisioning_job_events', 'support_access_grants',
    'platform_audit_logs', 'reserved_slugs']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (cp.platform_role() is not null)',
                   t || '_platform_read', t);
  end loop;
end $$;

-- Writes by role. Everything else is done by the server with the service role
-- after it has checked the platform role itself.
create policy subscription_plans_write on public.subscription_plans for all to authenticated
  using (cp.has_platform_role('super_admin', 'billing')) with check (cp.has_platform_role('super_admin', 'billing'));
create policy platform_users_write on public.platform_users for all to authenticated
  using (cp.has_platform_role('super_admin')) with check (cp.has_platform_role('super_admin'));

-- Public plan catalogue for the pricing / registration page.
create policy subscription_plans_public on public.subscription_plans for select to anon
  using (is_public and is_active);
grant select on public.subscription_plans to anon;

revoke all on all tables in schema public from anon;
grant select on public.subscription_plans to anon;

grant usage on schema cp to authenticated, service_role;
revoke execute on all functions in schema cp from public;
grant execute on function cp.platform_role(), cp.has_platform_role(public.platform_role[]) to authenticated, service_role;
revoke execute on function public.claim_provisioning_job(text, integer) from public, anon, authenticated;
grant execute on function public.claim_provisioning_job(text, integer) to service_role;

-- -----------------------------------------------------------------------------
-- Default plan catalogue. Prices are placeholders (0) to be set by the Super
-- Admin in the UI before launch; nothing in code depends on these values.
-- -----------------------------------------------------------------------------
insert into public.subscription_plans (code, name, description, tier, infrastructure_model,
                                      price_monthly_minor, price_annual_minor, features, limits, sort_order)
values
  ('starter', 'Starter', 'QR ordering, POS and essentials for a single outlet.', 'starter', 'shared', 0, 0,
   array['qr_ordering','pos','orders','basic_reports','menu','tables'],
   '{"branches":1,"staff":5,"products":150,"tables":30}', 10),
  ('professional', 'Professional', 'Dedicated database, kitchen display, inventory, CRM and WhatsApp.', 'professional', 'dedicated_db', 0, 0,
   array['qr_ordering','pos','orders','basic_reports','menu','tables','kitchen_display','inventory','recipes',
         'suppliers','expenses','crm','loyalty','whatsapp','advanced_reports','staff_management'],
   '{"branches":3,"staff":30,"products":1000,"tables":150}', 20),
  ('enterprise', 'Enterprise', 'Dedicated deployment and database, custom domain, multi-branch.', 'enterprise', 'dedicated_deployment', 0, 0,
   array['qr_ordering','pos','orders','basic_reports','menu','tables','kitchen_display','inventory','recipes',
         'suppliers','expenses','crm','loyalty','whatsapp','advanced_reports','staff_management','multi_branch',
         'custom_domain','advanced_permissions','chatwoot','n8n','ai_assistant','priority_support'],
   '{"branches":null,"staff":null,"products":null,"tables":null}', 30)
on conflict (code) do nothing;
