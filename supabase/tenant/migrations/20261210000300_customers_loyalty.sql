-- =============================================================================
-- 0003 Customers (CRM), consent, feedback, reservations, loyalty, coupons
-- =============================================================================

create table public.customers (
  id                  uuid primary key default gen_random_uuid(),
  tenant_id           uuid not null references public.tenants(id) on delete cascade,
  customer_code       text not null default upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10)),
  name                text check (length(name) <= 120),
  phone               text check (phone is null or phone ~ '^\+[1-9][0-9]{6,14}$'),  -- E.164
  email               citext,
  birthday            date,
  tags                text[] not null default '{}',
  preferences         jsonb not null default '{}'::jsonb,
  -- denormalised aggregates, maintained by order completion logic
  total_orders        integer not null default 0,
  total_spent_minor   bigint not null default 0,
  last_order_at       timestamptz,
  first_order_at      timestamptz,
  chatwoot_contact_id text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  deleted_at          timestamptz,               -- erasure requests anonymise + soft delete
  check (phone is not null or email is not null or name is not null),
  unique (tenant_id, customer_code),
  unique (tenant_id, id)
);
create unique index customers_phone_live on public.customers (tenant_id, phone) where phone is not null and deleted_at is null;
create index customers_last_order_idx on public.customers (tenant_id, last_order_at desc);
create trigger customers_touch before update on public.customers
  for each row execute function app.touch_updated_at();

create table public.customer_addresses (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null,
  customer_id  uuid not null,
  label        text,
  line1        text not null,
  line2        text,
  city         text,
  postal_code  text,
  latitude     numeric(9,6),
  longitude    numeric(9,6),
  is_default   boolean not null default false,
  created_at   timestamptz not null default now(),
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id) on delete cascade
);

-- Consent ledger: every grant/revoke is a new row; the latest row per
-- (customer, channel, purpose) is the effective state.
create table public.customer_consents (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null,
  customer_id  uuid not null,
  channel      text not null check (channel in ('whatsapp', 'email', 'sms')),
  purpose      text not null check (purpose in ('transactional', 'marketing')),
  granted      boolean not null,
  source       text not null check (source in ('qr_checkout', 'pos', 'staff', 'import', 'whatsapp_reply', 'api')),
  evidence     jsonb not null default '{}'::jsonb,     -- wording shown, ip, user agent
  captured_at  timestamptz not null default now(),
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id) on delete cascade
);
create index customer_consents_lookup on public.customer_consents (customer_id, channel, purpose, captured_at desc);
create trigger customer_consents_append_only before update or delete on public.customer_consents
  for each row execute function app.prevent_mutation();

create or replace view public.customer_consent_state with (security_invoker = true) as
select distinct on (customer_id, channel, purpose)
  tenant_id, customer_id, channel, purpose, granted, captured_at
from public.customer_consents
order by customer_id, channel, purpose, captured_at desc;

create table public.customer_notes (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null,
  customer_id  uuid not null,
  body         text not null check (length(body) between 1 and 4000),
  kind         text not null default 'note' check (kind in ('note', 'complaint', 'support')),
  created_by   uuid,
  created_at   timestamptz not null default now(),
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id) on delete cascade
);

create type public.reservation_status as enum ('requested', 'confirmed', 'seated', 'completed', 'cancelled', 'no_show');

create table public.reservations (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null,
  branch_id        uuid not null,
  table_id         uuid,
  customer_id      uuid,
  guest_name       text not null,
  guest_phone      text,
  party_size       integer not null check (party_size between 1 and 200),
  reserved_for     timestamptz not null,
  duration_minutes integer not null default 90 check (duration_minutes between 15 and 600),
  status           public.reservation_status not null default 'requested',
  notes            text,
  created_by       uuid,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  foreign key (tenant_id, branch_id) references public.branches(tenant_id, id) on delete cascade,
  foreign key (tenant_id, table_id) references public.restaurant_tables(tenant_id, id),
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id)
);
create index reservations_branch_time on public.reservations (tenant_id, branch_id, reserved_for);
create trigger reservations_touch before update on public.reservations
  for each row execute function app.touch_updated_at();

-- -----------------------------------------------------------------------------
-- Loyalty
-- -----------------------------------------------------------------------------
create table public.loyalty_settings (
  tenant_id                 uuid primary key references public.tenants(id) on delete cascade,
  is_enabled                boolean not null default false,
  points_per_100_minor      numeric(10,4) not null default 1 check (points_per_100_minor >= 0), -- points earned per 100 paise (₹1)
  point_value_minor         integer not null default 100 check (point_value_minor >= 0),       -- value of 1 point in paise when redeemed
  min_redeem_points         integer not null default 0 check (min_redeem_points >= 0),
  max_redeem_pct_bps        integer not null default 5000 check (max_redeem_pct_bps between 0 and 10000),
  points_expiry_days        integer check (points_expiry_days is null or points_expiry_days > 0),
  referral_reward_points    integer not null default 0,
  birthday_reward_points    integer not null default 0,
  updated_at                timestamptz not null default now()
);

create table public.membership_tiers (
  id                   uuid primary key default gen_random_uuid(),
  tenant_id            uuid not null references public.tenants(id) on delete cascade,
  name                 text not null,
  min_lifetime_points  integer not null check (min_lifetime_points >= 0),
  earn_multiplier_bps  integer not null default 10000 check (earn_multiplier_bps between 0 and 100000),
  benefits             jsonb not null default '[]'::jsonb,
  unique (tenant_id, name),
  unique (tenant_id, id)
);

create table public.loyalty_accounts (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null,
  customer_id      uuid not null,
  points_balance   integer not null default 0 check (points_balance >= 0),
  lifetime_points  integer not null default 0 check (lifetime_points >= 0),
  tier_id          uuid,
  referral_code    text not null default upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
  referred_by_account_id uuid,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (tenant_id, customer_id),
  unique (tenant_id, referral_code),
  unique (tenant_id, id),
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id) on delete cascade,
  foreign key (tenant_id, tier_id) references public.membership_tiers(tenant_id, id)
);

create type public.loyalty_txn_kind as enum ('earn', 'redeem', 'expire', 'adjust', 'referral', 'birthday', 'reversal');

-- Ledger. source_key makes credits idempotent (e.g. 'order:<uuid>:earn'):
-- a retried job cannot credit points twice.
create table public.loyalty_transactions (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null,
  account_id     uuid not null,
  kind           public.loyalty_txn_kind not null,
  points         integer not null check (points <> 0),
  balance_after  integer not null,
  order_id       uuid,
  source_key     text not null,
  note           text,
  created_by     uuid,
  created_at     timestamptz not null default now(),
  check ((kind in ('earn','referral','birthday') and points > 0)
      or (kind in ('redeem','expire') and points < 0)
      or kind in ('adjust','reversal')),
  unique (tenant_id, source_key),
  foreign key (tenant_id, account_id) references public.loyalty_accounts(tenant_id, id) on delete cascade
);
create index loyalty_transactions_account on public.loyalty_transactions (account_id, created_at desc);

-- Keeps the balance in step with the ledger inside the same transaction.
-- The row lock on loyalty_accounts serialises concurrent redemptions; the
-- CHECK (points_balance >= 0) rejects over-redemption.
create or replace function app.apply_loyalty_transaction() returns trigger
language plpgsql as $$
declare v_balance integer;
begin
  update public.loyalty_accounts
     set points_balance  = points_balance + new.points,
         lifetime_points = lifetime_points + greatest(new.points, 0) * (case when new.kind in ('earn','referral','birthday') then 1 else 0 end),
         updated_at      = now()
   where id = new.account_id and tenant_id = new.tenant_id
  returning points_balance into v_balance;
  if not found then
    raise exception 'loyalty account % not found', new.account_id;
  end if;
  new.balance_after := v_balance;
  return new;
end $$;

create trigger loyalty_transactions_apply before insert on public.loyalty_transactions
  for each row execute function app.apply_loyalty_transaction();
create trigger loyalty_transactions_append_only before update or delete on public.loyalty_transactions
  for each row execute function app.prevent_mutation();

-- -----------------------------------------------------------------------------
-- Coupons & campaigns
-- -----------------------------------------------------------------------------
create type public.discount_kind as enum ('percent', 'flat');

create table public.coupons (
  id                        uuid primary key default gen_random_uuid(),
  tenant_id                 uuid not null references public.tenants(id) on delete cascade,
  code                      citext not null check (code ~ '^[A-Za-z0-9_-]{3,32}$'),
  name                      text not null,
  campaign                  text,
  kind                      public.discount_kind not null,
  value                     integer not null check (value > 0),     -- bps for percent, minor units for flat
  max_discount_minor        bigint check (max_discount_minor is null or max_discount_minor > 0),
  min_order_minor           bigint not null default 0 check (min_order_minor >= 0),
  starts_at                 timestamptz,
  ends_at                   timestamptz,
  usage_limit_total         integer check (usage_limit_total is null or usage_limit_total > 0),
  usage_limit_per_customer  integer check (usage_limit_per_customer is null or usage_limit_per_customer > 0),
  applies_to                jsonb not null default '{"all": true}'::jsonb,
  branch_ids                uuid[],
  is_active                 boolean not null default true,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now(),
  check (kind <> 'percent' or value <= 10000),
  check (ends_at is null or starts_at is null or ends_at > starts_at),
  unique (tenant_id, code),
  unique (tenant_id, id)
);
create trigger coupons_touch before update on public.coupons
  for each row execute function app.touch_updated_at();

create table public.customer_feedback (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null,
  branch_id    uuid,
  order_id     uuid,                     -- FK added in 0004 once orders exists
  customer_id  uuid,
  rating       smallint not null check (rating between 1 and 5),
  comment      text check (length(comment) <= 2000),
  categories   text[] not null default '{}',   -- food, service, ambience
  status       text not null default 'new' check (status in ('new', 'acknowledged', 'resolved')),
  resolved_by  uuid,
  created_at   timestamptz not null default now(),
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id) on delete set null (customer_id)
);
create index customer_feedback_tenant_time on public.customer_feedback (tenant_id, created_at desc);
