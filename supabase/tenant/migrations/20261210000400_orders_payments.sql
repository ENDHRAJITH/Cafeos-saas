-- =============================================================================
-- 0004 Orders, order state machine, kitchen tickets, payments, refunds
-- =============================================================================

create type public.order_type as enum ('dine_in', 'takeaway', 'delivery', 'counter');
create type public.order_source as enum ('qr', 'pos', 'online', 'api');
create type public.order_status as enum (
  'pending_payment', 'confirmed', 'accepted', 'preparing', 'ready', 'completed', 'cancelled', 'refunded'
);
create type public.payment_state as enum ('unpaid', 'pending', 'paid', 'partially_refunded', 'refunded', 'failed');

-- Per-branch, per-business-day running order numbers (#1, #2, ... reset daily).
create table public.order_counters (
  tenant_id      uuid not null,
  branch_id      uuid not null,
  business_date  date not null,
  last_value     integer not null default 0,
  primary key (branch_id, business_date),
  foreign key (tenant_id, branch_id) references public.branches(tenant_id, id) on delete cascade
);

create table public.orders (
  id                     uuid primary key default gen_random_uuid(),
  tenant_id              uuid not null references public.tenants(id) on delete cascade,
  branch_id              uuid not null,
  order_number           integer not null,
  business_date          date not null,
  order_type             public.order_type not null,
  source                 public.order_source not null,
  status                 public.order_status not null default 'pending_payment',
  payment_status         public.payment_state not null default 'unpaid',
  table_id               uuid,
  table_session_id       uuid,
  qr_code_id             uuid,
  customer_id            uuid,
  customer_name          text check (length(customer_name) <= 120),
  customer_phone         text check (customer_phone is null or customer_phone ~ '^\+[1-9][0-9]{6,14}$'),
  notes                  text check (length(notes) <= 1000),
  -- amounts (minor units) — always computed server-side from catalogue prices
  subtotal_minor         bigint not null check (subtotal_minor >= 0),
  discount_minor         bigint not null default 0 check (discount_minor >= 0),
  tax_minor              bigint not null default 0 check (tax_minor >= 0),
  tax_inclusive          boolean not null default false,  -- true: item prices already contain tax_minor
  service_charge_minor   bigint not null default 0 check (service_charge_minor >= 0),
  delivery_charge_minor  bigint not null default 0 check (delivery_charge_minor >= 0),
  round_off_minor        bigint not null default 0 check (round_off_minor between -99 and 99),
  total_minor            bigint not null check (total_minor >= 0),
  currency               text not null default 'INR',
  coupon_id              uuid,
  loyalty_points_redeemed integer not null default 0 check (loyalty_points_redeemed >= 0),
  priority               boolean not null default false,
  created_by             uuid,             -- staff user for POS orders, null for QR
  handled_by             uuid,             -- cashier / server responsible
  cancel_reason          text,
  idempotency_key        text not null,    -- client-generated per checkout attempt
  placed_at              timestamptz not null default now(),
  confirmed_at           timestamptz,
  accepted_at            timestamptz,
  preparing_at           timestamptz,
  ready_at               timestamptz,
  completed_at           timestamptz,
  cancelled_at           timestamptz,
  refunded_at            timestamptz,
  inventory_deducted_at  timestamptz,
  inventory_reversed_at  timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  check (total_minor = subtotal_minor - discount_minor + (case when tax_inclusive then 0 else tax_minor end)
                       + service_charge_minor + delivery_charge_minor + round_off_minor),
  check (discount_minor <= subtotal_minor),
  check (order_type <> 'dine_in' or table_id is not null or source = 'pos'),
  unique (tenant_id, idempotency_key),
  unique (branch_id, business_date, order_number),
  unique (tenant_id, id),
  foreign key (tenant_id, branch_id) references public.branches(tenant_id, id),
  foreign key (tenant_id, table_id) references public.restaurant_tables(tenant_id, id),
  foreign key (tenant_id, table_session_id) references public.table_sessions(tenant_id, id),
  foreign key (tenant_id, qr_code_id) references public.qr_codes(tenant_id, id),
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id),
  foreign key (tenant_id, coupon_id) references public.coupons(tenant_id, id)
);
create index orders_tenant_placed on public.orders (tenant_id, placed_at desc);
create index orders_branch_status on public.orders (tenant_id, branch_id, status) where status not in ('completed', 'cancelled', 'refunded');
create index orders_customer on public.orders (tenant_id, customer_id, placed_at desc) where customer_id is not null;
create index orders_business_date on public.orders (tenant_id, branch_id, business_date);

create table public.order_items (
  id                  uuid primary key default gen_random_uuid(),
  tenant_id           uuid not null,
  order_id            uuid not null,
  product_id          uuid not null,
  variant_id          uuid,
  product_name        text not null,           -- snapshot at order time
  variant_name        text,
  unit_price_minor    bigint not null check (unit_price_minor >= 0),
  quantity            integer not null check (quantity between 1 and 999),
  addons_total_minor  bigint not null default 0 check (addons_total_minor >= 0),  -- per unit
  line_subtotal_minor bigint not null check (line_subtotal_minor >= 0),
  discount_minor      bigint not null default 0 check (discount_minor >= 0),
  tax_rate_bps        integer not null default 0 check (tax_rate_bps between 0 and 10000),
  tax_minor           bigint not null default 0 check (tax_minor >= 0),
  line_total_minor    bigint not null check (line_total_minor >= 0),
  notes               text check (length(notes) <= 500),
  kitchen_station_id  uuid,
  kitchen_status      text not null default 'pending' check (kitchen_status in ('pending', 'preparing', 'ready', 'served', 'cancelled')),
  created_at          timestamptz not null default now(),
  check (line_subtotal_minor = (unit_price_minor + addons_total_minor) * quantity),
  unique (tenant_id, id),
  foreign key (tenant_id, order_id) references public.orders(tenant_id, id) on delete cascade,
  foreign key (tenant_id, product_id) references public.products(tenant_id, id),
  foreign key (tenant_id, variant_id) references public.product_variants(tenant_id, id)
);
create index order_items_order on public.order_items (order_id);
create index order_items_product on public.order_items (tenant_id, product_id);

create table public.order_item_addons (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null,
  order_item_id  uuid not null,
  addon_id       uuid not null,
  addon_name     text not null,
  price_minor    bigint not null check (price_minor >= 0),
  quantity       integer not null default 1 check (quantity between 1 and 20),
  foreign key (tenant_id, order_item_id) references public.order_items(tenant_id, id) on delete cascade,
  foreign key (tenant_id, addon_id) references public.addons(tenant_id, id)
);
create index order_item_addons_item on public.order_item_addons (order_item_id);

create table public.order_status_history (
  id           bigint generated always as identity primary key,
  tenant_id    uuid not null,
  order_id     uuid not null,
  from_status  public.order_status,
  to_status    public.order_status not null,
  actor_id     uuid,
  actor_type   text not null,
  reason       text,
  created_at   timestamptz not null default now(),
  foreign key (tenant_id, order_id) references public.orders(tenant_id, id) on delete cascade
);
create index order_status_history_order on public.order_status_history (order_id, created_at);
create trigger order_status_history_append_only before update or delete on public.order_status_history
  for each row execute function app.prevent_mutation();

alter table public.customer_feedback
  add constraint customer_feedback_order_fk foreign key (tenant_id, order_id)
  references public.orders(tenant_id, id) on delete set null (order_id);
create unique index customer_feedback_one_per_order on public.customer_feedback (order_id) where order_id is not null;

create table public.coupon_redemptions (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null,
  coupon_id       uuid not null,
  order_id        uuid not null,
  customer_id     uuid,
  discount_minor  bigint not null check (discount_minor > 0),
  redeemed_at     timestamptz not null default now(),
  reversed_at     timestamptz,
  unique (order_id),
  foreign key (tenant_id, coupon_id) references public.coupons(tenant_id, id),
  foreign key (tenant_id, order_id) references public.orders(tenant_id, id) on delete cascade,
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id)
);
create index coupon_redemptions_coupon on public.coupon_redemptions (coupon_id) where reversed_at is null;

alter table public.loyalty_transactions
  add constraint loyalty_transactions_order_fk foreign key (tenant_id, order_id)
  references public.orders(tenant_id, id);

-- -----------------------------------------------------------------------------
-- Order state machine
-- -----------------------------------------------------------------------------
create or replace function app.order_transition_allowed(p_from public.order_status, p_to public.order_status)
returns boolean language sql immutable as $$
  select (p_from, p_to) in (
    ('pending_payment'::public.order_status, 'confirmed'::public.order_status),
    ('pending_payment', 'cancelled'),
    ('confirmed',  'accepted'),
    ('confirmed',  'cancelled'),
    ('accepted',   'preparing'),
    ('accepted',   'cancelled'),
    ('preparing',  'ready'),
    ('preparing',  'cancelled'),
    ('ready',      'completed'),
    ('completed',  'refunded'),
    ('cancelled',  'refunded')
  )
$$;
comment on function app.order_transition_allowed is
  'Single source of truth for order lifecycle. Mirrored in src/domain/orders/state-machine.ts (kept in sync by tests).';

create or replace function app.orders_before_write() returns trigger
language plpgsql as $$
declare
  v_tz text;
begin
  if tg_op = 'INSERT' then
    if new.status not in ('pending_payment', 'confirmed') then
      raise exception 'orders must be created as pending_payment or confirmed (got %)', new.status
        using errcode = 'check_violation';
    end if;
    select coalesce(b.timezone, bp.timezone, 'Asia/Kolkata') into v_tz
      from public.branches b
      left join public.business_profile bp on bp.tenant_id = b.tenant_id
     where b.id = new.branch_id;
    new.business_date := coalesce(new.business_date, (now() at time zone coalesce(v_tz, 'UTC'))::date);
    if new.order_number is null then
      insert into public.order_counters as c (tenant_id, branch_id, business_date, last_value)
      values (new.tenant_id, new.branch_id, new.business_date, 1)
      on conflict (branch_id, business_date) do update set last_value = c.last_value + 1
      returning last_value into new.order_number;
    end if;
    if new.status = 'confirmed' then new.confirmed_at := coalesce(new.confirmed_at, now()); end if;
    return new;
  end if;

  -- UPDATE: immutable columns
  if new.tenant_id <> old.tenant_id or new.branch_id <> old.branch_id
     or new.order_number <> old.order_number or new.business_date <> old.business_date
     or new.idempotency_key <> old.idempotency_key then
    raise exception 'order identity columns are immutable' using errcode = 'check_violation';
  end if;
  -- Money cannot change once the order left pending_payment.
  if old.status <> 'pending_payment' and (
       new.subtotal_minor <> old.subtotal_minor or new.discount_minor <> old.discount_minor
    or new.tax_minor <> old.tax_minor or new.total_minor <> old.total_minor
    or new.tax_inclusive <> old.tax_inclusive) then
    raise exception 'order amounts are locked after confirmation' using errcode = 'check_violation';
  end if;

  if new.status is distinct from old.status then
    if not app.order_transition_allowed(old.status, new.status) then
      raise exception 'illegal order status transition % -> %', old.status, new.status
        using errcode = 'check_violation';
    end if;
    if new.status = 'cancelled' and coalesce(btrim(new.cancel_reason), '') = '' then
      raise exception 'cancel_reason is required to cancel an order' using errcode = 'check_violation';
    end if;
    case new.status
      when 'confirmed' then new.confirmed_at := now();
      when 'accepted'  then new.accepted_at  := now();
      when 'preparing' then new.preparing_at := now();
      when 'ready'     then new.ready_at     := now();
      when 'completed' then new.completed_at := now();
      when 'cancelled' then new.cancelled_at := now();
      when 'refunded'  then new.refunded_at  := now();
      else null;
    end case;
  end if;
  new.updated_at := now();
  return new;
end $$;

create trigger orders_before_write before insert or update on public.orders
  for each row execute function app.orders_before_write();

create or replace function app.orders_after_write() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    insert into public.order_status_history (tenant_id, order_id, from_status, to_status, actor_id, actor_type, reason)
    values (new.tenant_id, new.id,
            case when tg_op = 'UPDATE' then old.status end,
            new.status, app.actor_id(), app.actor_type(),
            nullif(current_setting('app.transition_reason', true), ''));
  end if;
  return null;
end $$;

create trigger orders_after_write after insert or update on public.orders
  for each row execute function app.orders_after_write();

-- -----------------------------------------------------------------------------
-- Kitchen tickets: what the KDS reads and subscribes to via Realtime.
-- Contains NO prices/totals so kitchen staff never receive financial data.
-- -----------------------------------------------------------------------------
create table public.kitchen_tickets (
  order_id      uuid primary key,
  tenant_id     uuid not null,
  branch_id     uuid not null,
  order_number  integer not null,
  order_type    public.order_type not null,
  table_label   text,
  status        public.order_status not null,
  priority      boolean not null default false,
  station_ids   uuid[] not null default '{}',
  items         jsonb not null,      -- [{id,name,variant,qty,notes,station_id,addons:[...] }]
  notes         text,
  placed_at     timestamptz not null,
  confirmed_at  timestamptz,
  accepted_at   timestamptz,
  preparing_at  timestamptz,
  ready_at      timestamptz,
  updated_at    timestamptz not null default now(),
  foreign key (tenant_id, order_id) references public.orders(tenant_id, id) on delete cascade
);
create index kitchen_tickets_board on public.kitchen_tickets (tenant_id, branch_id, status)
  where status in ('confirmed', 'accepted', 'preparing', 'ready');

create or replace function app.sync_kitchen_ticket() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.status = 'pending_payment' then
    return null;  -- unpaid orders never reach the kitchen
  end if;

  if not exists (select 1 from public.kitchen_tickets where order_id = new.id) then
    if new.status <> 'confirmed' then return null; end if;
    insert into public.kitchen_tickets (order_id, tenant_id, branch_id, order_number, order_type, table_label,
                                        status, priority, station_ids, items, notes, placed_at, confirmed_at)
    select new.id, new.tenant_id, new.branch_id, new.order_number, new.order_type, t.label,
           new.status, new.priority,
           coalesce((select array_agg(distinct oi.kitchen_station_id) filter (where oi.kitchen_station_id is not null)
                       from public.order_items oi where oi.order_id = new.id), '{}'),
           coalesce((select jsonb_agg(jsonb_build_object(
                        'id', oi.id, 'name', oi.product_name, 'variant', oi.variant_name,
                        'qty', oi.quantity, 'notes', oi.notes, 'station_id', oi.kitchen_station_id,
                        'addons', coalesce((select jsonb_agg(jsonb_build_object('name', a.addon_name, 'qty', a.quantity))
                                              from public.order_item_addons a where a.order_item_id = oi.id), '[]'::jsonb))
                        order by oi.created_at)
                       from public.order_items oi where oi.order_id = new.id), '[]'::jsonb),
           new.notes, new.placed_at, new.confirmed_at
      from (select 1) x
      left join public.restaurant_tables t on t.id = new.table_id;
  else
    update public.kitchen_tickets
       set status = new.status, priority = new.priority,
           accepted_at = new.accepted_at, preparing_at = new.preparing_at, ready_at = new.ready_at,
           updated_at = now()
     where order_id = new.id;
  end if;
  return null;
end $$;

-- Deferred so items inserted in the same transaction as the order are included.
create constraint trigger orders_kitchen_ticket after insert or update on public.orders
  deferrable initially deferred
  for each row execute function app.sync_kitchen_ticket();

-- RPC for staff-initiated transitions. Permission depends on the target state,
-- so kitchen staff can move food forward but cannot cancel or refund.
create or replace function public.transition_order(p_order_id uuid, p_to public.order_status, p_reason text default null)
returns public.orders
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_order public.orders;
  v_perm  text;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'order not found' using errcode = 'no_data_found';
  end if;

  v_perm := case p_to
    when 'accepted'  then 'kitchen.update'
    when 'preparing' then 'kitchen.update'
    when 'ready'     then 'kitchen.update'
    when 'completed' then 'orders.update_status'
    when 'cancelled' then 'orders.cancel'
    when 'refunded'  then 'payments.refund'
    else null  -- 'confirmed' only via payment confirmation / cash recording
  end;
  if v_perm is null or not app.can_write(v_order.tenant_id, v_perm)
     or not app.has_branch_access(v_order.tenant_id, v_order.branch_id) then
    raise exception 'not authorized to move order to %', p_to using errcode = 'insufficient_privilege';
  end if;

  perform set_config('app.actor_type', 'staff', true);
  perform set_config('app.transition_reason', coalesce(p_reason, ''), true);

  update public.orders
     set status = p_to,
         cancel_reason = case when p_to = 'cancelled' then p_reason else cancel_reason end
   where id = p_order_id
  returning * into v_order;

  perform app.write_audit(v_order.tenant_id, 'order.status.' || p_to::text, 'order', v_order.id::text,
                          null, jsonb_build_object('status', p_to, 'reason', p_reason), v_order.branch_id);
  return v_order;
end $$;

-- -----------------------------------------------------------------------------
-- Payments
-- -----------------------------------------------------------------------------
create type public.payment_method as enum ('upi', 'card', 'netbanking', 'wallet', 'cash', 'manual', 'other');
create type public.payment_status as enum ('created', 'authorized', 'captured', 'failed', 'refunded', 'partially_refunded');

create table public.payments (
  id                    uuid primary key default gen_random_uuid(),
  tenant_id             uuid not null,
  branch_id             uuid not null,
  order_id              uuid not null,
  method                public.payment_method not null,
  provider              text check (provider in ('razorpay')),           -- null for cash/manual
  provider_order_id     text,
  provider_payment_id   text,
  amount_minor          bigint not null check (amount_minor > 0),
  refunded_minor        bigint not null default 0 check (refunded_minor >= 0),
  currency              text not null default 'INR',
  status                public.payment_status not null default 'created',
  verification_source   text check (verification_source in ('signature', 'webhook', 'manual', 'provider_fetch')),
  verified_at           timestamptz,
  failure_code          text,
  failure_reason        text,
  recorded_by           uuid,               -- staff who recorded cash/manual
  idempotency_key       text not null,
  provider_payload      jsonb,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  check (refunded_minor <= amount_minor),
  check (provider is not null or method in ('cash', 'manual', 'other')),
  check (status <> 'captured' or verified_at is not null),
  unique (tenant_id, idempotency_key),
  unique (tenant_id, id),
  foreign key (tenant_id, order_id) references public.orders(tenant_id, id),
  foreign key (tenant_id, branch_id) references public.branches(tenant_id, id)
);
create unique index payments_provider_payment on public.payments (provider, provider_payment_id) where provider_payment_id is not null;
create unique index payments_provider_order on public.payments (provider, provider_order_id) where provider_order_id is not null;
create index payments_order on public.payments (order_id);
create index payments_tenant_time on public.payments (tenant_id, created_at desc);
create trigger payments_touch before update on public.payments
  for each row execute function app.touch_updated_at();

-- Raw provider webhook inbox. unique(provider, event_id) makes duplicate
-- deliveries a no-op (insert ... on conflict do nothing).
create table public.payment_webhooks (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id) on delete cascade,
  provider          text not null,
  event_id          text not null,
  event_type        text not null,
  signature_valid   boolean not null,
  payload           jsonb not null,
  received_at       timestamptz not null default now(),
  processed_at      timestamptz,
  processing_error  text,
  attempts          integer not null default 0,
  unique (provider, event_id)
);
create index payment_webhooks_unprocessed on public.payment_webhooks (received_at) where processed_at is null;

create table public.refunds (
  id                  uuid primary key default gen_random_uuid(),
  tenant_id           uuid not null,
  payment_id          uuid not null,
  order_id            uuid not null,
  amount_minor        bigint not null check (amount_minor > 0),
  reason              text not null,
  status              text not null default 'requested' check (status in ('requested', 'processing', 'processed', 'failed')),
  provider_refund_id  text,
  requested_by        uuid,
  idempotency_key     text not null,
  failure_reason      text,
  created_at          timestamptz not null default now(),
  processed_at        timestamptz,
  unique (tenant_id, idempotency_key),
  foreign key (tenant_id, payment_id) references public.payments(tenant_id, id),
  foreign key (tenant_id, order_id) references public.orders(tenant_id, id)
);
create unique index refunds_provider_id on public.refunds (provider_refund_id) where provider_refund_id is not null;

-- Guard: total requested+processed refunds can never exceed the payment.
create or replace function app.refunds_guard() returns trigger
language plpgsql as $$
declare v_amount bigint; v_used bigint;
begin
  select amount_minor into v_amount from public.payments where id = new.payment_id for update;
  select coalesce(sum(amount_minor), 0) into v_used from public.refunds
   where payment_id = new.payment_id and status <> 'failed' and id <> new.id;
  if v_used + new.amount_minor > v_amount then
    raise exception 'refund total % exceeds payment amount %', v_used + new.amount_minor, v_amount
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger refunds_guard before insert or update of amount_minor, status on public.refunds
  for each row execute function app.refunds_guard();

create table public.payment_reconciliation (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  provider         text not null,
  settlement_id    text not null,
  settled_on       date not null,
  expected_minor   bigint not null,
  settled_minor    bigint not null,
  fees_minor       bigint not null default 0,
  tax_on_fees_minor bigint not null default 0,
  status           text not null default 'pending' check (status in ('pending', 'matched', 'mismatch', 'resolved')),
  details          jsonb not null default '{}'::jsonb,
  created_at       timestamptz not null default now(),
  unique (provider, settlement_id)
);
