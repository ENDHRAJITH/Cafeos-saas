-- =============================================================================
-- CafeOS tenant data plane — 0001 foundation
--
-- This schema is applied identically to:
--   * the shared tenant pool project(s)  (Starter: many tenants, isolated by RLS)
--   * dedicated tenant projects          (Professional/Enterprise: one tenant)
-- Every tenant-owned table carries tenant_id so the same code and policies work
-- in both modes and a tenant can be moved between them by copying rows.
--
-- Conventions
--   * UUID primary keys (gen_random_uuid()).
--   * Money: bigint minor units (paise). Rates: integer basis points (1% = 100).
--   * created_at / updated_at on mutable tables; deleted_at for soft deletion.
--   * Ledgers (stock, loyalty, status history, audit) are append-only.
-- =============================================================================

create extension if not exists pgcrypto;
create extension if not exists citext;

create schema if not exists app;
comment on schema app is 'CafeOS helper functions (authorization, business rules). Not exposed over the REST API.';

-- -----------------------------------------------------------------------------
-- Generic helpers
-- -----------------------------------------------------------------------------
create or replace function app.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

create or replace function app.prevent_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'table %.% is append-only', tg_table_schema, tg_table_name
    using errcode = 'P0001';
end $$;

-- Actor context: server code sets these with set_config(..., true) inside the
-- transaction so triggers can attribute changes (staff user, system, webhook).
create or replace function app.actor_id() returns uuid
language sql stable as $$
  select coalesce(
    nullif(current_setting('app.actor_id', true), '')::uuid,
    auth.uid()
  )
$$;

create or replace function app.actor_type() returns text
language sql stable as $$
  select coalesce(nullif(current_setting('app.actor_type', true), ''),
                  case when auth.uid() is not null then 'staff' else 'system' end)
$$;

-- -----------------------------------------------------------------------------
-- Tenants (local mirror of the control-plane tenant record)
-- -----------------------------------------------------------------------------
create type public.tenant_status as enum ('active', 'suspended', 'read_only', 'closed');

create table public.tenants (
  id              uuid primary key,                -- same id as control plane
  slug            text not null unique check (slug ~ '^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$'),
  name            text not null check (length(name) between 2 and 120),
  status          public.tenant_status not null default 'active',
  plan_code       text not null,
  features        text[] not null default '{}',     -- synced from subscription plan
  limits          jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create trigger tenants_touch before update on public.tenants
  for each row execute function app.touch_updated_at();
comment on table public.tenants is 'Mirror of control-plane tenant (status, plan features). Written only by the provisioning/sync worker (service role).';

-- -----------------------------------------------------------------------------
-- Profiles: one per auth user (a person may work for several tenants in the
-- shared pool, so profile is NOT tenant-owned; membership is staff_profiles).
-- -----------------------------------------------------------------------------
create table public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  full_name   text check (length(full_name) <= 120),
  phone       text check (phone is null or phone ~ '^\+[1-9][0-9]{6,14}$'),
  avatar_path text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create trigger profiles_touch before update on public.profiles
  for each row execute function app.touch_updated_at();

create or replace function app.handle_new_auth_user() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, nullif(new.raw_user_meta_data->>'full_name', ''))
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function app.handle_new_auth_user();

-- -----------------------------------------------------------------------------
-- RBAC: global permission catalogue, per-tenant roles
-- -----------------------------------------------------------------------------
create table public.permissions (
  key         text primary key check (key ~ '^[a-z_]+\.[a-z_]+$'),
  module      text not null,
  description text not null,
  is_sensitive boolean not null default false   -- financial / administrative
);
comment on table public.permissions is 'Global permission catalogue (not tenant-owned). Seeded by migration.';

create table public.roles (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  key         text not null check (key ~ '^[a-z_]{2,40}$'),
  name        text not null,
  description text,
  is_system   boolean not null default false,  -- system roles cannot be deleted
  is_owner    boolean not null default false,  -- owner role implicitly has every permission
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (tenant_id, key),
  unique (tenant_id, id)
);
create trigger roles_touch before update on public.roles
  for each row execute function app.touch_updated_at();

create table public.role_permissions (
  tenant_id      uuid not null references public.tenants(id) on delete cascade,
  role_id        uuid not null,
  permission_key text not null references public.permissions(key) on delete cascade,
  created_at     timestamptz not null default now(),
  primary key (role_id, permission_key),
  foreign key (tenant_id, role_id) references public.roles(tenant_id, id) on delete cascade
);

-- -----------------------------------------------------------------------------
-- Business & branches
-- -----------------------------------------------------------------------------
create type public.order_ready_mode as enum ('whatsapp', 'counter', 'table_delivery', 'combined');
create type public.inventory_deduction_stage as enum ('disabled', 'on_confirmed', 'on_completed');

create table public.business_profile (
  tenant_id            uuid primary key references public.tenants(id) on delete cascade,
  display_name         text not null check (length(display_name) between 2 and 120),
  legal_name           text,
  tax_registration_no  text,                         -- e.g. GSTIN
  email                citext,
  phone                text,
  address_line1        text,
  address_line2        text,
  city                 text,
  state                text,
  postal_code          text,
  country              text not null default 'IN' check (country ~ '^[A-Z]{2}$'),
  currency             text not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  timezone             text not null default 'Asia/Kolkata',
  logo_path            text,
  brand_primary_color  text check (brand_primary_color is null or brand_primary_color ~ '^#[0-9a-fA-F]{6}$'),
  order_ready_mode     public.order_ready_mode not null default 'counter',
  inventory_deduction_stage public.inventory_deduction_stage not null default 'on_completed',
  allow_negative_stock boolean not null default true,
  prices_include_tax   boolean not null default false,
  receipt_footer       text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create trigger business_profile_touch before update on public.business_profile
  for each row execute function app.touch_updated_at();

create table public.branches (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  code        text not null check (code ~ '^[A-Z0-9-]{2,16}$'),
  name        text not null,
  phone       text,
  address     text,
  city        text,
  timezone    text,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz,
  unique (tenant_id, code),
  unique (tenant_id, id)
);
create trigger branches_touch before update on public.branches
  for each row execute function app.touch_updated_at();

create table public.branch_settings (
  branch_id                  uuid primary key,
  tenant_id                  uuid not null,
  accepts_qr_orders          boolean not null default true,
  accepts_takeaway           boolean not null default true,
  accepts_delivery           boolean not null default false,
  service_charge_bps         integer not null default 0 check (service_charge_bps between 0 and 3000),
  delivery_charge_minor      bigint not null default 0 check (delivery_charge_minor >= 0),
  order_ready_mode           public.order_ready_mode,          -- null = use business default
  kitchen_auto_accept        boolean not null default false,
  cash_orders_require_staff  boolean not null default true,
  updated_at                 timestamptz not null default now(),
  foreign key (tenant_id, branch_id) references public.branches(tenant_id, id) on delete cascade
);
create trigger branch_settings_touch before update on public.branch_settings
  for each row execute function app.touch_updated_at();

create table public.business_hours (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null,
  branch_id  uuid not null,
  weekday    smallint not null check (weekday between 0 and 6),  -- 0 = Sunday
  opens_at   time,
  closes_at  time,
  is_closed  boolean not null default false,
  check (is_closed or (opens_at is not null and closes_at is not null)),
  unique (branch_id, weekday, opens_at),
  foreign key (tenant_id, branch_id) references public.branches(tenant_id, id) on delete cascade
);

create table public.tax_settings (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  name         text not null,                 -- "GST 5%"
  rate_bps     integer not null check (rate_bps between 0 and 10000),
  components   jsonb not null default '[]'::jsonb,  -- e.g. [{"name":"CGST","rate_bps":250},{"name":"SGST","rate_bps":250}]
  is_default   boolean not null default false,
  is_active    boolean not null default true,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (tenant_id, name),
  unique (tenant_id, id)
);
create unique index tax_settings_one_default on public.tax_settings (tenant_id) where is_default;
create trigger tax_settings_touch before update on public.tax_settings
  for each row execute function app.touch_updated_at();

-- -----------------------------------------------------------------------------
-- Staff membership, attendance, shifts
-- -----------------------------------------------------------------------------
create type public.staff_status as enum ('invited', 'active', 'suspended', 'removed');

create table public.staff_profiles (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id) on delete cascade,
  user_id        uuid not null references auth.users(id) on delete cascade,
  role_id        uuid not null,
  branch_ids     uuid[],                        -- null = all branches
  employee_code  text,
  display_name   text not null,
  status         public.staff_status not null default 'invited',
  pos_pin_hash   text,                          -- bcrypt/argon hash, never plaintext
  hourly_rate_minor bigint check (hourly_rate_minor is null or hourly_rate_minor >= 0),
  joined_at      date,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (tenant_id, user_id),
  unique (tenant_id, employee_code),
  unique (tenant_id, id),
  foreign key (tenant_id, role_id) references public.roles(tenant_id, id)
);
create index staff_profiles_user_idx on public.staff_profiles (user_id) where status = 'active';
create trigger staff_profiles_touch before update on public.staff_profiles
  for each row execute function app.touch_updated_at();

create table public.staff_shifts (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null,
  branch_id   uuid not null,
  staff_id    uuid not null,
  starts_at   timestamptz not null,
  ends_at     timestamptz not null check (ends_at > starts_at),
  notes       text,
  created_at  timestamptz not null default now(),
  foreign key (tenant_id, staff_id) references public.staff_profiles(tenant_id, id) on delete cascade,
  foreign key (tenant_id, branch_id) references public.branches(tenant_id, id) on delete cascade
);
create index staff_shifts_staff_idx on public.staff_shifts (tenant_id, staff_id, starts_at);

-- Clock-in / clock-out (attendance) sessions.
create table public.staff_sessions (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null,
  branch_id     uuid not null,
  staff_id      uuid not null,
  clock_in_at   timestamptz not null default now(),
  clock_out_at  timestamptz check (clock_out_at is null or clock_out_at > clock_in_at),
  source        text not null default 'app' check (source in ('app', 'pos', 'manual')),
  notes         text,
  foreign key (tenant_id, staff_id) references public.staff_profiles(tenant_id, id) on delete cascade,
  foreign key (tenant_id, branch_id) references public.branches(tenant_id, id) on delete cascade
);
create unique index staff_sessions_one_open on public.staff_sessions (staff_id) where clock_out_at is null;

-- -----------------------------------------------------------------------------
-- Authorization functions (used by RLS and RPCs)
-- SECURITY DEFINER so policies can consult membership without recursive RLS.
-- -----------------------------------------------------------------------------
create or replace function app.is_tenant_member(p_tenant uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1
    from public.staff_profiles s
    join public.tenants t on t.id = s.tenant_id
    where s.tenant_id = p_tenant
      and s.user_id = auth.uid()
      and s.status = 'active'
      and t.status in ('active', 'read_only')
  )
$$;

create or replace function app.has_permission(p_tenant uuid, p_permission text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1
    from public.staff_profiles s
    join public.tenants t on t.id = s.tenant_id
    join public.roles r on r.id = s.role_id
    where s.tenant_id = p_tenant
      and s.user_id = auth.uid()
      and s.status = 'active'
      and t.status in ('active', 'read_only')
      and (
        r.is_owner
        or exists (select 1 from public.role_permissions rp
                   where rp.role_id = r.id and rp.permission_key = p_permission)
      )
  )
$$;

-- Write checks additionally require the tenant not to be read-only.
create or replace function app.can_write(p_tenant uuid, p_permission text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.has_permission(p_tenant, p_permission)
     and exists (select 1 from public.tenants t where t.id = p_tenant and t.status = 'active')
$$;

create or replace function app.has_branch_access(p_tenant uuid, p_branch uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_branch is null or exists (
    select 1 from public.staff_profiles s
    where s.tenant_id = p_tenant
      and s.user_id = auth.uid()
      and s.status = 'active'
      and (s.branch_ids is null or p_branch = any (s.branch_ids))
  )
$$;

create or replace function app.has_feature(p_tenant uuid, p_feature text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.tenants t
                 where t.id = p_tenant and p_feature = any (t.features))
$$;

-- -----------------------------------------------------------------------------
-- Audit log (append-only)
-- -----------------------------------------------------------------------------
create table public.audit_logs (
  id           bigint generated always as identity primary key,
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  branch_id    uuid,
  actor_id     uuid,
  actor_type   text not null check (actor_type in ('staff', 'customer', 'system', 'webhook', 'platform_support')),
  action       text not null,              -- e.g. 'menu.product.update'
  entity_type  text not null,
  entity_id    text,
  before_data  jsonb,
  after_data   jsonb,
  ip_address   inet,
  user_agent   text,
  created_at   timestamptz not null default now()
);
create index audit_logs_tenant_time_idx on public.audit_logs (tenant_id, created_at desc);
create index audit_logs_entity_idx on public.audit_logs (tenant_id, entity_type, entity_id);
create trigger audit_logs_append_only before update or delete on public.audit_logs
  for each row execute function app.prevent_mutation();

create or replace function app.write_audit(
  p_tenant uuid, p_action text, p_entity_type text, p_entity_id text,
  p_before jsonb default null, p_after jsonb default null, p_branch uuid default null
) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into public.audit_logs (tenant_id, branch_id, actor_id, actor_type, action, entity_type, entity_id, before_data, after_data)
  values (p_tenant, p_branch, app.actor_id(), app.actor_type(), p_action, p_entity_type, p_entity_id, p_before, p_after)
$$;
