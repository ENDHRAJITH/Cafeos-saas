-- =============================================================================
-- Phase 5: POS billing, kitchen display support and day close
--
-- POS orders are priced by the app server (src/domain/ordering/cart.ts) from
-- the catalogue, exactly like QR orders. The browser never sends prices. So
-- that a cashier cannot call the function directly with made-up prices, it is
-- service_role only: the server authorizes the staff member first, then calls
-- it with that staff member as p_actor and the function authorizes the actor
-- AGAIN with the normal permission checks.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- New permission: close the business day (cash count). Managers and admins.
-- -----------------------------------------------------------------------------
insert into public.permissions (key, module, description, is_sensitive)
values ('pos.close_day', 'pos', 'Close the day and count cash', true)
on conflict (key) do nothing;

insert into app.default_role_permissions (role_key, permission_key)
values ('admin', 'pos.close_day'), ('manager', 'pos.close_day')
on conflict do nothing;

-- Existing tenants: grant it to their system admin and manager roles.
insert into public.role_permissions (tenant_id, role_id, permission_key)
select r.tenant_id, r.id, 'pos.close_day'
  from public.roles r
 where r.is_system and r.key in ('admin', 'manager')
on conflict do nothing;

-- -----------------------------------------------------------------------------
-- Runs the rest of the transaction as a given staff user, so auth.uid(),
-- permission checks, RLS-style helpers and audit rows all see that user.
-- Only callable inside service_role functions (it is not granted to anyone).
-- -----------------------------------------------------------------------------
create or replace function app.act_as(p_user uuid) returns void
language plpgsql as $$
begin
  if p_user is null then
    raise exception 'actor required' using errcode = 'insufficient_privilege';
  end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('app.actor_type', 'staff', true);
end $$;
revoke all on function app.act_as(uuid) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- Writes order lines + extras; returns the sum of line subtotals.
-- -----------------------------------------------------------------------------
create or replace function app.insert_order_lines(p_tenant uuid, p_order_id uuid, p_items jsonb) returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_item    jsonb;
  v_addon   jsonb;
  v_item_id uuid;
  v_sum     bigint := 0;
begin
  for v_item in select * from jsonb_array_elements(p_items) loop
    insert into public.order_items (tenant_id, order_id, product_id, variant_id, product_name, variant_name,
                                    unit_price_minor, quantity, addons_total_minor, line_subtotal_minor,
                                    discount_minor, tax_rate_bps, tax_minor, line_total_minor, notes, kitchen_station_id)
    values (p_tenant, p_order_id, (v_item->>'product_id')::uuid, nullif(v_item->>'variant_id', '')::uuid,
            v_item->>'product_name', nullif(v_item->>'variant_name', ''),
            (v_item->>'unit_price_minor')::bigint, (v_item->>'quantity')::integer,
            coalesce((v_item->>'addons_total_minor')::bigint, 0), (v_item->>'line_subtotal_minor')::bigint,
            coalesce((v_item->>'discount_minor')::bigint, 0), coalesce((v_item->>'tax_rate_bps')::integer, 0),
            coalesce((v_item->>'tax_minor')::bigint, 0), (v_item->>'line_total_minor')::bigint,
            nullif(btrim(v_item->>'notes'), ''), nullif(v_item->>'kitchen_station_id', '')::uuid)
    returning id into v_item_id;
    v_sum := v_sum + (v_item->>'line_subtotal_minor')::bigint;

    for v_addon in select * from jsonb_array_elements(coalesce(v_item->'addons', '[]'::jsonb)) loop
      insert into public.order_item_addons (tenant_id, order_item_id, addon_id, addon_name, price_minor, quantity)
      values (p_tenant, v_item_id, (v_addon->>'addon_id')::uuid, v_addon->>'addon_name',
              (v_addon->>'price_minor')::bigint, coalesce((v_addon->>'quantity')::integer, 1));
    end loop;
  end loop;
  return v_sum;
end $$;
revoke all on function app.insert_order_lines(uuid, uuid, jsonb) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- create_pos_order (service_role only; the actor is re-authorized here)
--
-- p_order:    { order_type, table_id?, customer_name?, customer_phone?, notes?, amounts... }
-- p_payments: [] = send to kitchen, pay later
--             [{ method: cash|upi|card, amount_minor }] = paid now; must add up to the total
-- Staff orders go straight to the kitchen (status confirmed).
-- -----------------------------------------------------------------------------
create or replace function public.create_pos_order(
  p_tenant          uuid,
  p_actor           uuid,
  p_branch          uuid,
  p_idempotency_key text,
  p_order           jsonb,
  p_items           jsonb,
  p_payments        jsonb default '[]'::jsonb
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_existing  public.orders;
  v_type      public.order_type;
  v_table     uuid := nullif(p_order->>'table_id', '')::uuid;
  v_session   uuid;
  v_customer  uuid;
  v_phone     text := nullif(btrim(p_order->>'customer_phone'), '');
  v_name      text := nullif(btrim(p_order->>'customer_name'), '');
  v_order     public.orders;
  v_sum       bigint;
  v_pay       jsonb;
  v_paid      bigint := 0;
  v_n         integer := 0;
begin
  perform app.act_as(p_actor);

  if not app.can_write(p_tenant, 'pos.use') or not app.can_write(p_tenant, 'orders.create')
     or not app.has_branch_access(p_tenant, p_branch) then
    raise exception 'not authorized to bill' using errcode = 'insufficient_privilege';
  end if;
  if jsonb_typeof(coalesce(p_payments, '[]'::jsonb)) <> 'array' then
    raise exception 'payments must be an array' using errcode = 'check_violation';
  end if;
  if jsonb_array_length(coalesce(p_payments, '[]'::jsonb)) > 0 and not app.can_write(p_tenant, 'payments.record_manual') then
    raise exception 'not authorized to take payments' using errcode = 'insufficient_privilege';
  end if;
  if p_idempotency_key is null or p_idempotency_key !~ '^[A-Za-z0-9_-]{20,64}$' then
    raise exception 'invalid idempotency key' using errcode = 'check_violation';
  end if;

  select * into v_existing from public.orders where tenant_id = p_tenant and idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object('order_id', v_existing.id, 'order_number', v_existing.order_number,
                              'status', v_existing.status, 'payment_status', v_existing.payment_status, 'created', false);
  end if;

  if not exists (select 1 from public.branches where tenant_id = p_tenant and id = p_branch and is_active and deleted_at is null) then
    raise exception 'branch not active' using errcode = 'P0001', hint = 'branch_inactive';
  end if;

  v_type := (p_order->>'order_type')::public.order_type;
  if v_type not in ('dine_in', 'takeaway', 'counter') then
    raise exception 'unsupported order type' using errcode = 'check_violation';
  end if;
  if v_table is not null then
    if v_type <> 'dine_in' then
      raise exception 'only dine-in orders have a table' using errcode = 'check_violation';
    end if;
    if not exists (select 1 from public.restaurant_tables
                    where tenant_id = p_tenant and id = v_table and branch_id = p_branch and is_active) then
      raise exception 'table not found in this branch' using errcode = 'P0001', hint = 'table_invalid';
    end if;
  end if;

  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 50 then
    raise exception 'order needs between 1 and 50 lines' using errcode = 'check_violation';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_items) i
     where not exists (select 1 from public.products p
                        where p.tenant_id = p_tenant and p.id = (i->>'product_id')::uuid
                          and p.deleted_at is null and p.is_available)
  ) then
    raise exception 'product unavailable' using errcode = 'P0001', hint = 'product_unavailable';
  end if;

  if v_phone is not null then
    insert into public.customers as c (tenant_id, name, phone)
    values (p_tenant, v_name, v_phone)
    on conflict (tenant_id, phone) where phone is not null and deleted_at is null
      do update set name = coalesce(c.name, excluded.name)
    returning id into v_customer;
  end if;

  if v_table is not null then
    select id into v_session from public.table_sessions where table_id = v_table and status = 'open';
    if v_session is null then
      insert into public.table_sessions (tenant_id, branch_id, table_id, opened_by)
      values (p_tenant, p_branch, v_table, p_actor)
      on conflict (table_id) where status = 'open' do nothing
      returning id into v_session;
      if v_session is null then
        select id into v_session from public.table_sessions where table_id = v_table and status = 'open';
      end if;
      update public.restaurant_tables set status = 'occupied' where id = v_table and status = 'available';
    end if;
  end if;

  begin
    insert into public.orders (tenant_id, branch_id, order_type, source, status, payment_status,
                               table_id, table_session_id, customer_id, customer_name, customer_phone, notes,
                               subtotal_minor, discount_minor, tax_minor, tax_inclusive, service_charge_minor,
                               delivery_charge_minor, round_off_minor, total_minor, idempotency_key,
                               created_by, handled_by)
    values (p_tenant, p_branch, v_type, 'pos', 'confirmed', 'unpaid',
            v_table, v_session, v_customer, v_name, v_phone, nullif(btrim(p_order->>'notes'), ''),
            (p_order->>'subtotal_minor')::bigint, 0,
            (p_order->>'tax_minor')::bigint, (p_order->>'tax_inclusive')::boolean,
            (p_order->>'service_charge_minor')::bigint, 0,
            coalesce((p_order->>'round_off_minor')::bigint, 0), (p_order->>'total_minor')::bigint, p_idempotency_key,
            p_actor, p_actor)
    returning * into v_order;
  exception when unique_violation then
    select * into v_existing from public.orders where tenant_id = p_tenant and idempotency_key = p_idempotency_key;
    if not found then raise; end if;
    return jsonb_build_object('order_id', v_existing.id, 'order_number', v_existing.order_number,
                              'status', v_existing.status, 'payment_status', v_existing.payment_status, 'created', false);
  end;

  v_sum := app.insert_order_lines(p_tenant, v_order.id, p_items);
  if v_sum <> v_order.subtotal_minor then
    raise exception 'line subtotals do not add up to the order subtotal' using errcode = 'check_violation';
  end if;

  -- Payments taken at the counter (split allowed). They must cover the total exactly.
  for v_pay in select * from jsonb_array_elements(coalesce(p_payments, '[]'::jsonb)) loop
    v_n := v_n + 1;
    if v_n > 4 then
      raise exception 'at most 4 payments per bill' using errcode = 'check_violation';
    end if;
    if (v_pay->>'method') not in ('cash', 'upi', 'card') or coalesce((v_pay->>'amount_minor')::bigint, 0) <= 0 then
      raise exception 'invalid payment line' using errcode = 'check_violation';
    end if;
    insert into public.payments (tenant_id, branch_id, order_id, method, provider, amount_minor, currency, status,
                                 verification_source, verified_at, recorded_by, idempotency_key)
    values (p_tenant, p_branch, v_order.id, (v_pay->>'method')::public.payment_method, null,
            (v_pay->>'amount_minor')::bigint, v_order.currency, 'captured', 'manual', now(), p_actor,
            'pos:' || p_idempotency_key || ':' || v_n);
    v_paid := v_paid + (v_pay->>'amount_minor')::bigint;
  end loop;
  if v_n > 0 then
    if v_paid <> v_order.total_minor then
      raise exception 'payments (%) must equal the bill total (%)', v_paid, v_order.total_minor
        using errcode = 'check_violation', hint = 'payment_mismatch';
    end if;
    update public.orders set payment_status = 'paid' where id = v_order.id returning * into v_order;
  end if;

  perform app.write_audit(p_tenant, 'order.pos_created', 'order', v_order.id::text, null,
                          jsonb_build_object('total_minor', v_order.total_minor, 'payment_status', v_order.payment_status,
                                             'payments', coalesce(p_payments, '[]'::jsonb)),
                          p_branch);

  return jsonb_build_object('order_id', v_order.id, 'order_number', v_order.order_number,
                            'status', v_order.status, 'payment_status', v_order.payment_status, 'created', true);
end $$;

revoke all on function public.create_pos_order(uuid, uuid, uuid, text, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.create_pos_order(uuid, uuid, uuid, text, jsonb, jsonb, jsonb) to service_role;

-- -----------------------------------------------------------------------------
-- Day close: one row per branch and business date. Totals are computed by the
-- database from captured payments, never sent by the browser.
-- -----------------------------------------------------------------------------
create table public.day_closings (
  id                   uuid primary key default gen_random_uuid(),
  tenant_id            uuid not null references public.tenants(id) on delete cascade,
  branch_id            uuid not null,
  business_date        date not null,
  orders_count         integer not null,
  cancelled_count      integer not null,
  open_orders_count    integer not null,
  gross_sales_minor    bigint not null,
  tax_minor            bigint not null,
  unpaid_minor         bigint not null,
  payments             jsonb not null,               -- {"cash": n, "upi": n, "card": n, ...}
  opening_float_minor  bigint not null default 0 check (opening_float_minor >= 0),
  expected_cash_minor  bigint not null,
  counted_cash_minor   bigint not null check (counted_cash_minor >= 0),
  difference_minor     bigint generated always as (counted_cash_minor - expected_cash_minor) stored,
  notes                text check (length(notes) <= 500),
  closed_by            uuid not null,
  closed_at            timestamptz not null default now(),
  unique (branch_id, business_date),
  foreign key (tenant_id, branch_id) references public.branches(tenant_id, id)
);
create index day_closings_tenant on public.day_closings (tenant_id, business_date desc);

alter table public.day_closings enable row level security;
alter table public.day_closings force row level security;
create policy day_closings_read on public.day_closings for select to authenticated
  using ((app.has_permission(tenant_id, 'pos.close_day') or app.has_permission(tenant_id, 'reports.financial'))
         and app.has_branch_access(tenant_id, branch_id));
revoke all on public.day_closings from anon, authenticated;
grant select on public.day_closings to authenticated;
-- No insert/update/delete policy: rows are written only by close_business_day and never changed.
create trigger day_closings_append_only before update or delete on public.day_closings
  for each row execute function app.prevent_mutation();

create or replace function app.day_summary(p_tenant uuid, p_branch uuid, p_date date) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  with o as (
    select * from public.orders where tenant_id = p_tenant and branch_id = p_branch and business_date = p_date
  ), p as (
    select pay.method::text as method, sum(pay.amount_minor - pay.refunded_minor) as amount
      from public.payments pay join o on o.id = pay.order_id
     where pay.status in ('captured', 'partially_refunded')
     group by pay.method
  )
  select jsonb_build_object(
    'orders_count',      (select count(*) from o where status not in ('cancelled', 'refunded')),
    'cancelled_count',   (select count(*) from o where status in ('cancelled', 'refunded')),
    'open_orders_count', (select count(*) from o where status in ('pending_payment', 'confirmed', 'accepted', 'preparing', 'ready')),
    'gross_sales_minor', (select coalesce(sum(total_minor), 0) from o where status not in ('cancelled', 'refunded')),
    'tax_minor',         (select coalesce(sum(tax_minor), 0) from o where status not in ('cancelled', 'refunded')),
    'unpaid_minor',      (select coalesce(sum(total_minor), 0) from o
                           where status not in ('cancelled', 'refunded') and payment_status <> 'paid'),
    'payments',          coalesce((select jsonb_object_agg(method, amount) from p), '{}'::jsonb)
  )
$$;
revoke all on function app.day_summary(uuid, uuid, date) from public, anon, authenticated;

-- Preview for the day-close screen (same numbers the close will store).
create or replace function public.preview_business_day(p_branch uuid, p_date date) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_tenant uuid;
begin
  select tenant_id into v_tenant from public.branches where id = p_branch;
  if v_tenant is null or not app.has_permission(v_tenant, 'pos.close_day') or not app.has_branch_access(v_tenant, p_branch) then
    raise exception 'not authorized' using errcode = 'insufficient_privilege';
  end if;
  return app.day_summary(v_tenant, p_branch, p_date);
end $$;
revoke all on function public.preview_business_day(uuid, date) from public, anon;
grant execute on function public.preview_business_day(uuid, date) to authenticated;

create or replace function public.close_business_day(
  p_branch uuid, p_date date, p_opening_float_minor bigint, p_counted_cash_minor bigint, p_notes text default null
) returns public.day_closings
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_tenant uuid;
  v_tz     text;
  v_today  date;
  v_s      jsonb;
  v_row    public.day_closings;
begin
  select b.tenant_id, coalesce(b.timezone, bp.timezone, 'Asia/Kolkata') into v_tenant, v_tz
    from public.branches b left join public.business_profile bp on bp.tenant_id = b.tenant_id
   where b.id = p_branch;
  if v_tenant is null or not app.can_write(v_tenant, 'pos.close_day') or not app.has_branch_access(v_tenant, p_branch) then
    raise exception 'not authorized to close the day' using errcode = 'insufficient_privilege';
  end if;
  v_today := (now() at time zone v_tz)::date;
  if p_date is null or p_date > v_today then
    raise exception 'cannot close a future day' using errcode = 'check_violation';
  end if;
  if coalesce(p_opening_float_minor, -1) < 0 or coalesce(p_counted_cash_minor, -1) < 0 then
    raise exception 'amounts must be zero or more' using errcode = 'check_violation';
  end if;

  -- One close per branch and day; serialize concurrent attempts.
  perform pg_advisory_xact_lock(hashtextextended(p_branch::text || p_date::text, 0));
  v_s := app.day_summary(v_tenant, p_branch, p_date);
  perform set_config('app.actor_type', 'staff', true);
  insert into public.day_closings (tenant_id, branch_id, business_date, orders_count, cancelled_count, open_orders_count,
                                   gross_sales_minor, tax_minor, unpaid_minor, payments, opening_float_minor,
                                   expected_cash_minor, counted_cash_minor, notes, closed_by)
  values (v_tenant, p_branch, p_date, (v_s->>'orders_count')::int, (v_s->>'cancelled_count')::int,
          (v_s->>'open_orders_count')::int, (v_s->>'gross_sales_minor')::bigint, (v_s->>'tax_minor')::bigint,
          (v_s->>'unpaid_minor')::bigint, v_s->'payments', p_opening_float_minor,
          p_opening_float_minor + coalesce((v_s->'payments'->>'cash')::bigint, 0), p_counted_cash_minor,
          nullif(btrim(p_notes), ''), auth.uid())
  returning * into v_row;

  perform app.write_audit(v_tenant, 'day.closed', 'day_closing', v_row.id::text, null,
                          jsonb_build_object('business_date', p_date, 'expected_cash_minor', v_row.expected_cash_minor,
                                             'counted_cash_minor', v_row.counted_cash_minor,
                                             'difference_minor', v_row.difference_minor),
                          p_branch);
  return v_row;
end $$;
revoke all on function public.close_business_day(uuid, date, bigint, bigint, text) from public, anon;
grant execute on function public.close_business_day(uuid, date, bigint, bigint, text) to authenticated;
