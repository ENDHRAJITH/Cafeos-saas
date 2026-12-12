-- =============================================================================
-- Phase 9: plan features enforced by the database, and reports.
--
-- 1. app.has_permission now also requires the plan feature a permission belongs
--    to (e.g. inventory.* needs the "inventory" feature). Owners are not exempt:
--    the plan decides what the business bought, the role decides who may use it.
--    Kitchen and order permissions are never gated (orders must always flow).
-- 2. Offers/codes/points need "loyalty", automatic WhatsApp needs "whatsapp",
--    QR ordering needs "qr_ordering".
-- 3. public.report(...) returns one report as jsonb, computed in the database
--    from real orders, payments, stock movements and expenses.
-- =============================================================================

create or replace function app.permission_feature(p_permission text) returns text
language sql immutable set search_path = pg_temp as $$
  select case
    when p_permission like 'pos.%' or p_permission = 'discounts.apply' then 'pos'
    when p_permission like 'inventory.%' then 'inventory'
    when p_permission = 'recipes.manage' then 'recipes'
    when p_permission like 'suppliers.%' or p_permission like 'purchases.%' then 'suppliers'
    when p_permission like 'expenses.%' then 'expenses'
    when p_permission like 'customers.%' or p_permission = 'feedback.view' then 'crm'
    when p_permission = 'loyalty.manage' then 'loyalty'
    when p_permission like 'notifications.%' then 'whatsapp'
    when p_permission like 'reports.%' then 'basic_reports'
    else null
  end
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
      and (app.permission_feature(p_permission) is null or app.permission_feature(p_permission) = any (t.features))
      and (
        r.is_owner
        or exists (select 1 from public.role_permissions rp
                   where rp.role_id = r.id and rp.permission_key = p_permission)
      )
  )
$$;

create or replace function app.coupon_problem(
  c public.coupons, p_branch uuid, p_channel text, p_subtotal bigint,
  p_customer uuid, p_has_phone boolean, p_exclude_order uuid, p_at timestamptz
) returns text language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tz text; v_local timestamp; v_t time; v_used integer;
begin
  -- Offers and codes belong to the loyalty feature of the plan.
  if not app.has_feature(c.tenant_id, 'loyalty') then return 'not_in_plan'; end if;
  if not c.is_active then return 'inactive'; end if;
  if c.starts_at is not null and p_at < c.starts_at then return 'not_started'; end if;
  if c.ends_at is not null and p_at >= c.ends_at then return 'expired'; end if;
  if c.branch_ids is not null and not (p_branch = any (c.branch_ids)) then return 'wrong_branch'; end if;
  if not (p_channel = any (c.channels)) then return 'wrong_channel'; end if;
  if c.valid_days is not null or c.valid_from is not null then
    select coalesce(b.timezone, bp.timezone, 'Asia/Kolkata') into v_tz
      from public.branches b left join public.business_profile bp on bp.tenant_id = b.tenant_id where b.id = p_branch;
    v_local := p_at at time zone coalesce(v_tz, 'Asia/Kolkata');
    if c.valid_days is not null and not (extract(dow from v_local)::smallint = any (c.valid_days)) then return 'not_today'; end if;
    v_t := v_local::time;
    if c.valid_from is not null and not (
         (c.valid_from < c.valid_to and v_t >= c.valid_from and v_t < c.valid_to)
      or (c.valid_from > c.valid_to and (v_t >= c.valid_from or v_t < c.valid_to))) then
      return 'not_now';
    end if;
  end if;
  if p_subtotal < c.min_order_minor then return 'min_order'; end if;
  if c.usage_limit_total is not null then
    select count(*) into v_used from public.coupon_redemptions
     where coupon_id = c.id and reversed_at is null and order_id is distinct from p_exclude_order;
    if v_used >= c.usage_limit_total then return 'used_up'; end if;
  end if;
  if c.usage_limit_per_customer is not null or c.first_order_only then
    if p_customer is null and not p_has_phone then return 'needs_phone'; end if;
    if p_customer is not null and c.usage_limit_per_customer is not null then
      select count(*) into v_used from public.coupon_redemptions
       where coupon_id = c.id and customer_id = p_customer and reversed_at is null and order_id is distinct from p_exclude_order;
      if v_used >= c.usage_limit_per_customer then return 'already_used'; end if;
    end if;
    if p_customer is not null and c.first_order_only and exists (
         select 1 from public.orders o where o.tenant_id = c.tenant_id and o.customer_id = p_customer
            and o.status not in ('cancelled', 'refunded') and o.id is distinct from p_exclude_order) then
      return 'not_first_order';
    end if;
  end if;
  return null;
end $$;

create or replace function public.quote_promotions(
  p_tenant uuid, p_branch uuid, p_channel text, p_subtotal bigint, p_code text default null, p_phone text default null
) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_cust public.customers; v_has_phone boolean := nullif(btrim(p_phone), '') is not null;
  c public.coupons; v_problem text; v_code_problem text; v_chosen jsonb; v_best jsonb; v_best_amt bigint := 0; v_amt bigint;
  v_offers jsonb := '[]'::jsonb; v_ls public.loyalty_settings; v_acct public.loyalty_accounts;
begin
  if p_channel not in ('qr', 'pos') then raise exception 'invalid channel' using errcode = 'check_violation'; end if;
  if v_has_phone then
    select * into v_cust from public.customers where tenant_id = p_tenant and phone = btrim(p_phone) and deleted_at is null;
  end if;

  if nullif(btrim(p_code), '') is not null then
    select * into c from public.coupons where tenant_id = p_tenant and code = btrim(p_code)::citext and not auto_apply;
    if not found then
      v_code_problem := 'not_found';
    else
      v_code_problem := app.coupon_problem(c, p_branch, p_channel, p_subtotal, v_cust.id, v_has_phone, null, now());
      if v_code_problem is null then
        v_chosen := jsonb_build_object('id', c.id, 'code', c.code, 'name', c.name, 'auto', false,
                                       'discount_minor', app.coupon_amount(c.kind, c.value, c.max_discount_minor, p_subtotal));
      elsif v_code_problem = 'min_order' then
        v_chosen := null;
        v_code_problem := 'min_order:' || c.min_order_minor;
      end if;
    end if;
  end if;

  for c in select * from public.coupons where tenant_id = p_tenant and auto_apply and is_active order by created_at loop
    v_problem := app.coupon_problem(c, p_branch, p_channel, p_subtotal, v_cust.id, v_has_phone, null, now());
    if v_problem is null or v_problem in ('min_order', 'needs_phone') then
      v_offers := v_offers || jsonb_build_object('name', c.name, 'description', c.description, 'kind', c.kind, 'value', c.value,
                                                 'max_discount_minor', c.max_discount_minor, 'min_order_minor', c.min_order_minor,
                                                 'needs_phone', v_problem = 'needs_phone', 'first_order_only', c.first_order_only);
    end if;
    if v_problem is null then
      v_amt := app.coupon_amount(c.kind, c.value, c.max_discount_minor, p_subtotal);
      if v_amt > v_best_amt then
        v_best_amt := v_amt;
        v_best := jsonb_build_object('id', c.id, 'code', c.code, 'name', c.name, 'auto', true, 'discount_minor', v_amt);
      end if;
    end if;
  end loop;

  select * into v_ls from public.loyalty_settings where tenant_id = p_tenant;
  if v_cust.id is not null then
    select * into v_acct from public.loyalty_accounts where tenant_id = p_tenant and customer_id = v_cust.id;
  end if;

  return jsonb_build_object(
    'coupon', coalesce(v_chosen, v_best),
    'code_problem', v_code_problem,
    'offers', v_offers,
    'customer', case when v_cust.id is null then null else jsonb_build_object(
        'id', v_cust.id, 'name', v_cust.name, 'total_orders', v_cust.total_orders, 'total_spent_minor', v_cust.total_spent_minor,
        'last_order_at', v_cust.last_order_at, 'points_balance', coalesce(v_acct.points_balance, 0)) end,
    'loyalty', case when v_ls.tenant_id is null or not v_ls.is_enabled or not app.has_feature(p_tenant, 'loyalty') then null else jsonb_build_object(
        'point_value_minor', v_ls.point_value_minor, 'min_redeem_points', v_ls.min_redeem_points,
        'max_redeem_pct_bps', v_ls.max_redeem_pct_bps, 'points_per_100_minor', v_ls.points_per_100_minor) end
  );
end $$;

create or replace function app.apply_promotions(p_tenant uuid, p_order uuid, p_coupon uuid, p_points integer, p_channel text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  o public.orders; c public.coupons; ls public.loyalty_settings;
  v_problem text; v_cdisc bigint := 0; v_ldisc bigint := 0; v_cap bigint; v_acct uuid; v_bal integer;
  v_points integer := coalesce(p_points, 0);
begin
  select * into o from public.orders where tenant_id = p_tenant and id = p_order for update;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;

  if p_coupon is not null then
    -- Lock the coupon: concurrent orders can't both take the last use.
    select * into c from public.coupons where tenant_id = p_tenant and id = p_coupon for update;
    if not found then raise exception 'coupon not found' using errcode = 'check_violation', hint = 'coupon_not_found'; end if;
    v_problem := app.coupon_problem(c, o.branch_id, p_channel, o.subtotal_minor, o.customer_id, o.customer_phone is not null, o.id, now());
    if v_problem is not null then
      raise exception 'coupon cannot be used: %', v_problem using errcode = 'check_violation', hint = 'coupon_' || v_problem;
    end if;
    v_cdisc := app.coupon_amount(c.kind, c.value, c.max_discount_minor, o.subtotal_minor);
    if v_cdisc > 0 then
      insert into public.coupon_redemptions (tenant_id, coupon_id, order_id, customer_id, discount_minor)
      values (p_tenant, c.id, o.id, o.customer_id, v_cdisc);
    end if;
  end if;

  if v_points < 0 then raise exception 'invalid points' using errcode = 'check_violation'; end if;
  if v_points > 0 then
    if p_channel <> 'pos' then
      raise exception 'points can be redeemed at the counter only' using errcode = 'check_violation', hint = 'points_pos_only';
    end if;
    if o.customer_id is null then
      raise exception 'points need a customer' using errcode = 'check_violation', hint = 'points_need_customer';
    end if;
    select * into ls from public.loyalty_settings where tenant_id = p_tenant;
    if not found or not ls.is_enabled or ls.point_value_minor = 0 or not app.has_feature(p_tenant, 'loyalty') then
      raise exception 'loyalty is off' using errcode = 'check_violation', hint = 'loyalty_off';
    end if;
    if v_points < ls.min_redeem_points then
      raise exception 'below the minimum points to redeem' using errcode = 'check_violation', hint = 'points_below_min';
    end if;
    v_ldisc := v_points::bigint * ls.point_value_minor;
    v_cap := ((o.subtotal_minor - v_cdisc) * ls.max_redeem_pct_bps) / 10000;
    if v_ldisc > v_cap then
      raise exception 'points cover too much of the bill' using errcode = 'check_violation', hint = 'points_over_cap';
    end if;
    select id, points_balance into v_acct, v_bal from public.loyalty_accounts
     where tenant_id = p_tenant and customer_id = o.customer_id for update;
    if v_acct is null or v_bal < v_points then
      raise exception 'not enough points' using errcode = 'check_violation', hint = 'points_insufficient';
    end if;
    insert into public.loyalty_transactions (tenant_id, account_id, kind, points, balance_after, order_id, source_key, note, created_by)
    values (p_tenant, v_acct, 'redeem', -v_points, 0, o.id, 'order:' || o.id || ':redeem',
            'Used on bill #' || o.order_number, app.actor_id());
  end if;

  if o.discount_minor <> v_cdisc + v_ldisc then
    raise exception 'discount % does not match coupon % + points %', o.discount_minor, v_cdisc, v_ldisc
      using errcode = 'check_violation', hint = 'promotion_mismatch';
  end if;
  if v_cdisc + v_ldisc > 0 then
    update public.orders
       set coupon_id = case when v_cdisc > 0 then c.id end, coupon_discount_minor = v_cdisc,
           loyalty_points_redeemed = v_points, loyalty_discount_minor = v_ldisc
     where id = o.id;
  end if;
end $$;

create or replace function app.orders_loyalty_hook() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  ls public.loyalty_settings; v_acct uuid; v_pts integer; v_earned integer; v_redeemed integer; v_bal integer;
  v_done_now boolean := new.status = 'completed' and new.payment_status = 'paid';
  v_done_before boolean := old.status = 'completed' and old.payment_status = 'paid';
begin
  if v_done_now and not v_done_before and new.customer_id is not null then
    update public.customers
       set total_orders = total_orders + 1, total_spent_minor = total_spent_minor + new.total_minor,
           first_order_at = coalesce(first_order_at, new.placed_at),
           last_order_at = greatest(coalesce(last_order_at, new.placed_at), new.placed_at)
     where tenant_id = new.tenant_id and id = new.customer_id;
    select * into ls from public.loyalty_settings where tenant_id = new.tenant_id;
    if found and ls.is_enabled and ls.points_per_100_minor > 0 and app.has_feature(new.tenant_id, 'loyalty') then
      v_pts := floor(new.total_minor * ls.points_per_100_minor / 100)::integer;
      if v_pts > 0 then
        v_acct := app.ensure_loyalty_account(new.tenant_id, new.customer_id);
        if not exists (select 1 from public.loyalty_transactions where tenant_id = new.tenant_id and source_key = 'order:' || new.id || ':earn') then
          insert into public.loyalty_transactions (tenant_id, account_id, kind, points, balance_after, order_id, source_key, note)
          values (new.tenant_id, v_acct, 'earn', v_pts, 0, new.id, 'order:' || new.id || ':earn', 'Bill #' || new.order_number);
        end if;
      end if;
    end if;
  end if;

  if new.status in ('cancelled', 'refunded') and new.status is distinct from old.status then
    update public.coupon_redemptions set reversed_at = now() where order_id = new.id and reversed_at is null;
    select -points into v_redeemed from public.loyalty_transactions
     where tenant_id = new.tenant_id and source_key = 'order:' || new.id || ':redeem';
    select points into v_earned from public.loyalty_transactions
     where tenant_id = new.tenant_id and source_key = 'order:' || new.id || ':earn';
    if v_redeemed is not null or v_earned is not null then
      v_acct := app.ensure_loyalty_account(new.tenant_id, new.customer_id);
      if v_redeemed is not null then
        insert into public.loyalty_transactions (tenant_id, account_id, kind, points, balance_after, order_id, source_key, note)
        values (new.tenant_id, v_acct, 'reversal', v_redeemed, 0, new.id, 'order:' || new.id || ':redeem-reversal',
                'Points returned: bill #' || new.order_number || ' ' || new.status::text)
        on conflict (tenant_id, source_key) do nothing;
      end if;
      if v_earned is not null then
        select points_balance into v_bal from public.loyalty_accounts where id = v_acct;
        -- never push a balance below zero (points may already be spent); a refund must not fail on this
        if least(v_earned, v_bal) > 0 and not exists (select 1 from public.loyalty_transactions
             where tenant_id = new.tenant_id and source_key = 'order:' || new.id || ':earn-reversal') then
          insert into public.loyalty_transactions (tenant_id, account_id, kind, points, balance_after, order_id, source_key, note)
          values (new.tenant_id, v_acct, 'reversal', -least(v_earned, v_bal), 0, new.id, 'order:' || new.id || ':earn-reversal',
                  'Points taken back: bill #' || new.order_number || ' ' || new.status::text);
        end if;
      end if;
    end if;
    if old.status = 'completed' and old.payment_status = 'paid' and new.customer_id is not null then
      update public.customers set total_orders = greatest(total_orders - 1, 0), total_spent_minor = greatest(total_spent_minor - new.total_minor, 0)
       where tenant_id = new.tenant_id and id = new.customer_id;
    end if;
  end if;
  return null;
end $$;

create or replace function public.queue_order_notification(p_tenant uuid, p_order_id uuid, p_event_key text,
                                                           p_event_at timestamptz default now())
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_order    public.orders;
  v_settings public.whatsapp_settings;
  v_consent  boolean;
  v_status   text := 'queued';
  v_skip     text;
begin
  if p_event_key not in ('order_confirmed', 'order_ready', 'order_cancelled') then
    return 'ignored';
  end if;
  if p_event_at < now() - interval '2 hours' then
    return 'ignored';
  end if;
  select * into v_order from public.orders where tenant_id = p_tenant and id = p_order_id;
  if not found then return 'ignored'; end if;
  select * into v_settings from public.whatsapp_settings where tenant_id = p_tenant;

  if v_settings is null or v_settings.mode <> 'gateway' or not app.has_feature(p_tenant, 'whatsapp') then
    return 'ignored';                         -- no automatic messages: nothing to log
  elsif not coalesce((v_settings.events->>p_event_key)::boolean, false) then
    v_status := 'skipped'; v_skip := 'event_disabled';
  elsif v_order.customer_phone is null or v_order.customer_id is null then
    v_status := 'skipped'; v_skip := 'no_phone';
  else
    select c.granted into v_consent from public.customer_consents c
     where c.tenant_id = p_tenant and c.customer_id = v_order.customer_id
       and c.channel = 'whatsapp' and c.purpose = 'transactional'
     order by c.captured_at desc limit 1;
    if not coalesce(v_consent, false) then
      v_status := 'skipped'; v_skip := 'no_consent';
    end if;
  end if;

  insert into public.notification_logs (tenant_id, order_id, customer_id, channel, event_key, recipient, status, skip_reason,
                                        payload, dedupe_key, next_attempt_at)
  values (p_tenant, p_order_id, v_order.customer_id, 'whatsapp', p_event_key, v_order.customer_phone, v_status, v_skip,
          jsonb_build_object('order_number', v_order.order_number, 'order_type', v_order.order_type, 'source', v_order.source),
          'order:' || p_order_id || ':' || p_event_key || ':whatsapp',
          case when v_status = 'queued' then now() end)
  on conflict (tenant_id, dedupe_key) do nothing;
  return v_status;
end $$;

create or replace function public.create_qr_order_v2(
  p_tenant uuid, p_qr_token text, p_idempotency_key text, p_order jsonb, p_items jsonb, p_consent jsonb,
  p_coupon uuid default null
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare r jsonb;
begin
  if not app.has_feature(p_tenant, 'qr_ordering') then
    raise exception 'QR ordering is not part of this plan' using errcode = 'check_violation', hint = 'not_in_plan';
  end if;
  r := public.create_qr_order(p_tenant, p_qr_token, p_idempotency_key, p_order, p_items, p_consent);
  if (r->>'created')::boolean then
    perform app.apply_promotions(p_tenant, (r->>'order_id')::uuid, p_coupon, 0, 'qr');
  end if;
  return r;
end $$;

-- -----------------------------------------------------------------------------
-- Reports
--   p_kind: sales | items | hours | staff | profit
--   sales needs reports.view (basic_reports); items/hours/staff also need the
--   advanced_reports feature; profit needs reports.financial + advanced_reports.
--   p_branch null = every branch the staff member can see.
--   Dates are business dates (orders) / local dates in the branch time zone.
-- -----------------------------------------------------------------------------
create or replace function public.report(p_tenant uuid, p_kind text, p_branch uuid, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_branches uuid[]; v_staff_branches uuid[]; v_tz text; r jsonb;
begin
  perform app.require(app.has_permission(p_tenant, 'reports.view'), 'not allowed');
  if p_kind not in ('sales', 'items', 'hours', 'staff', 'profit') then
    perform app.bad_input('Unknown report', 'bad_kind');
  end if;
  if p_from is null or p_to is null or p_to < p_from then
    perform app.bad_input('Choose a valid date range', 'bad_range');
  end if;
  if p_to - p_from > 366 then
    perform app.bad_input('Choose at most one year', 'range_too_long');
  end if;
  if p_kind <> 'sales' then
    perform app.require(app.has_feature(p_tenant, 'advanced_reports'), 'This report is not part of your plan', 'not_in_plan');
  end if;
  if p_kind = 'profit' then
    perform app.require(app.has_permission(p_tenant, 'reports.financial'), 'You need the financial reports permission');
  end if;

  select s.branch_ids into v_staff_branches from public.staff_profiles s
   where s.tenant_id = p_tenant and s.user_id = auth.uid() and s.status = 'active';
  if p_branch is not null then
    perform app.require(app.has_branch_access(p_tenant, p_branch)
                        and exists (select 1 from public.branches where id = p_branch and tenant_id = p_tenant), 'not allowed');
    v_branches := array[p_branch];
  else
    select array_agg(b.id) into v_branches from public.branches b
     where b.tenant_id = p_tenant and (v_staff_branches is null or b.id = any (v_staff_branches));
  end if;
  v_branches := coalesce(v_branches, '{}');

  if p_kind = 'sales' then
    with o as (
      select * from public.orders
       where tenant_id = p_tenant and branch_id = any (v_branches) and business_date between p_from and p_to
    ), ok as (select * from o where status not in ('cancelled', 'refunded')),
    pay as (
      select p.method::text as method, sum(p.amount_minor - p.refunded_minor) as amount, count(*) as n
        from public.payments p join ok on ok.id = p.order_id
       where p.status in ('captured', 'partially_refunded') group by p.method
    ), days as (
      select d::date as day from generate_series(p_from, p_to, interval '1 day') d
    )
    select jsonb_build_object(
      'orders', (select count(*) from ok),
      'cancelled', (select count(*) from o where status in ('cancelled', 'refunded')),
      'cancelled_minor', (select coalesce(sum(total_minor), 0) from o where status in ('cancelled', 'refunded')),
      'items_sold', (select coalesce(sum(oi.quantity), 0) from public.order_items oi join ok on ok.id = oi.order_id),
      'subtotal_minor', (select coalesce(sum(subtotal_minor), 0) from ok),
      'discount_minor', (select coalesce(sum(discount_minor), 0) from ok),
      'coupon_minor', (select coalesce(sum(coupon_discount_minor), 0) from ok),
      'points_minor', (select coalesce(sum(loyalty_discount_minor), 0) from ok),
      'tax_minor', (select coalesce(sum(tax_minor), 0) from ok),
      'charges_minor', (select coalesce(sum(service_charge_minor + delivery_charge_minor + round_off_minor), 0) from ok),
      'total_minor', (select coalesce(sum(total_minor), 0) from ok),
      'net_minor', (select coalesce(sum(total_minor - tax_minor), 0) from ok),
      'unpaid_minor', (select coalesce(sum(total_minor), 0) from ok where payment_status <> 'paid'),
      'customers', (select count(distinct customer_id) from ok where customer_id is not null),
      'by_day', (select coalesce(jsonb_agg(jsonb_build_object(
                    'day', days.day,
                    'orders', (select count(*) from ok where business_date = days.day),
                    'total_minor', (select coalesce(sum(total_minor), 0) from ok where business_date = days.day))
                  order by days.day), '[]'::jsonb) from days),
      'by_source', (select coalesce(jsonb_object_agg(src, jsonb_build_object('orders', n, 'total_minor', amt)), '{}'::jsonb)
                      from (select source::text as src, count(*) n, sum(total_minor) amt from ok group by source) x),
      'by_type', (select coalesce(jsonb_object_agg(t, jsonb_build_object('orders', n, 'total_minor', amt)), '{}'::jsonb)
                    from (select order_type::text as t, count(*) n, sum(total_minor) amt from ok group by order_type) x),
      'by_payment', (select coalesce(jsonb_object_agg(method, jsonb_build_object('count', n, 'amount_minor', amount)), '{}'::jsonb) from pay),
      'by_branch', (select coalesce(jsonb_agg(jsonb_build_object('branch_id', b.id, 'name', b.name,
                      'orders', (select count(*) from ok where ok.branch_id = b.id),
                      'total_minor', (select coalesce(sum(total_minor), 0) from ok where ok.branch_id = b.id)) order by b.created_at), '[]'::jsonb)
                      from public.branches b where b.id = any (v_branches))
    ) into r;

  elsif p_kind = 'items' then
    with ok as (
      select id from public.orders
       where tenant_id = p_tenant and branch_id = any (v_branches) and business_date between p_from and p_to
         and status not in ('cancelled', 'refunded')
    ), li as (
      select oi.product_id, oi.product_name, oi.variant_name, oi.quantity, oi.line_total_minor, oi.discount_minor
        from public.order_items oi join ok on ok.id = oi.order_id
       where oi.kitchen_status <> 'cancelled'
    ), prod as (
      select li.product_id, min(li.product_name) as name, sum(li.quantity) as qty, sum(li.line_total_minor) as revenue,
             count(*) as lines
        from li group by li.product_id
    ), tot as (select coalesce(sum(revenue), 0) as revenue from prod)
    select jsonb_build_object(
      'revenue_minor', (select revenue from tot),
      'items', (select coalesce(jsonb_agg(jsonb_build_object(
                  'product_id', prod.product_id, 'name', coalesce(p.name, prod.name), 'category', c.name,
                  'qty', prod.qty, 'revenue_minor', prod.revenue,
                  'share_bps', case when tot.revenue > 0 then (prod.revenue * 10000 / tot.revenue) else 0 end)
                order by prod.revenue desc, prod.qty desc), '[]'::jsonb)
                from prod cross join tot
                left join public.products p on p.id = prod.product_id
                left join public.categories c on c.id = p.category_id),
      'categories', (select coalesce(jsonb_agg(jsonb_build_object('name', cat, 'qty', qty, 'revenue_minor', revenue) order by revenue desc), '[]'::jsonb)
                     from (select coalesce(c.name, 'Uncategorised') as cat, sum(prod.qty) qty, sum(prod.revenue) revenue
                             from prod left join public.products p on p.id = prod.product_id
                             left join public.categories c on c.id = p.category_id group by 1) x),
      'variants', (select coalesce(jsonb_agg(jsonb_build_object('name', name, 'variant', variant_name, 'qty', qty, 'revenue_minor', revenue)
                     order by qty desc), '[]'::jsonb)
                   from (select min(product_name) name, variant_name, sum(quantity) qty, sum(line_total_minor) revenue
                           from li where variant_name is not null group by product_id, variant_name) x)
    ) into r;

  elsif p_kind = 'hours' then
    with ok as (
      select o.total_minor, o.placed_at at time zone coalesce(b.timezone, bp.timezone, 'Asia/Kolkata') as local_at
        from public.orders o
        join public.branches b on b.id = o.branch_id
        left join public.business_profile bp on bp.tenant_id = o.tenant_id
       where o.tenant_id = p_tenant and o.branch_id = any (v_branches) and o.business_date between p_from and p_to
         and o.status not in ('cancelled', 'refunded')
    )
    select jsonb_build_object(
      'cells', (select coalesce(jsonb_agg(jsonb_build_object('dow', dow, 'hour', hr, 'orders', n, 'total_minor', amt)), '[]'::jsonb)
                from (select extract(dow from local_at)::int dow, extract(hour from local_at)::int hr, count(*) n, sum(total_minor) amt
                        from ok group by 1, 2) x),
      'by_hour', (select coalesce(jsonb_agg(jsonb_build_object('hour', hr, 'orders', n, 'total_minor', amt) order by hr), '[]'::jsonb)
                  from (select extract(hour from local_at)::int hr, count(*) n, sum(total_minor) amt from ok group by 1) x),
      'by_dow', (select coalesce(jsonb_agg(jsonb_build_object('dow', dow, 'orders', n, 'total_minor', amt) order by dow), '[]'::jsonb)
                 from (select extract(dow from local_at)::int dow, count(*) n, sum(total_minor) amt from ok group by 1) x)
    ) into r;

  elsif p_kind = 'staff' then
    with o as (
      select * from public.orders
       where tenant_id = p_tenant and branch_id = any (v_branches) and business_date between p_from and p_to
    ), billed as (
      select created_by as uid, count(*) filter (where status not in ('cancelled', 'refunded')) as orders,
             coalesce(sum(total_minor) filter (where status not in ('cancelled', 'refunded')), 0) as total,
             count(*) filter (where status in ('cancelled', 'refunded')) as cancelled,
             coalesce(sum(discount_minor) filter (where status not in ('cancelled', 'refunded')), 0) as discounts
        from o where source = 'pos' and created_by is not null group by created_by
    ), took as (
      select p.recorded_by as uid, p.method::text as method, sum(p.amount_minor - p.refunded_minor) as amount, count(*) n
        from public.payments p join o on o.id = p.order_id
       where p.status in ('captured', 'partially_refunded') and p.recorded_by is not null
       group by p.recorded_by, p.method
    ), people as (select uid from billed union select uid from took)
    select jsonb_build_object(
      'staff', (select coalesce(jsonb_agg(jsonb_build_object(
                  'name', coalesce(s.display_name, 'Former staff'), 'role', r2.name,
                  'pos_orders', coalesce(b.orders, 0), 'pos_total_minor', coalesce(b.total, 0),
                  'cancelled', coalesce(b.cancelled, 0), 'discount_minor', coalesce(b.discounts, 0),
                  'collected', (select coalesce(jsonb_object_agg(t.method, t.amount), '{}'::jsonb) from took t where t.uid = pp.uid),
                  'collected_minor', (select coalesce(sum(t.amount), 0) from took t where t.uid = pp.uid))
                order by coalesce(b.total, 0) desc), '[]'::jsonb)
                from people pp
                left join billed b on b.uid = pp.uid
                left join public.staff_profiles s on s.tenant_id = p_tenant and s.user_id = pp.uid
                left join public.roles r2 on r2.id = s.role_id),
      'qr_orders', (select count(*) from o where source = 'qr' and status not in ('cancelled', 'refunded')),
      'qr_total_minor', (select coalesce(sum(total_minor), 0) from o where source = 'qr' and status not in ('cancelled', 'refunded'))
    ) into r;

  else -- profit
    with ok as (
      select * from public.orders
       where tenant_id = p_tenant and branch_id = any (v_branches) and business_date between p_from and p_to
         and status not in ('cancelled', 'refunded')
    ), mv as (
      select m.movement_type, m.quantity, m.unit_cost_minor
        from public.stock_movements m
        join public.branches b on b.id = m.branch_id
        left join public.business_profile bp on bp.tenant_id = m.tenant_id
       where m.tenant_id = p_tenant and m.branch_id = any (v_branches)
         and (m.created_at at time zone coalesce(b.timezone, bp.timezone, 'Asia/Kolkata'))::date between p_from and p_to
    ), ex as (
      select e.amount_minor, e.tax_minor, c.name as category
        from public.expenses e join public.expense_categories c on c.id = e.category_id
       where e.tenant_id = p_tenant and e.deleted_at is null and e.expense_date between p_from and p_to
         and (e.branch_id is null or e.branch_id = any (v_branches))
    )
    select jsonb_build_object(
      'net_sales_minor', (select coalesce(sum(total_minor - tax_minor), 0) from ok),
      'tax_minor', (select coalesce(sum(tax_minor), 0) from ok),
      'food_cost_minor', (select coalesce(round(sum(-quantity * unit_cost_minor)), 0)::bigint from mv
                           where movement_type in ('sale_deduction', 'sale_reversal') and unit_cost_minor is not null),
      'uncosted_lines', (select count(*) from mv where movement_type in ('sale_deduction', 'sale_reversal') and unit_cost_minor is null),
      'wastage_minor', (select coalesce(round(sum(-quantity * unit_cost_minor)), 0)::bigint from mv
                         where movement_type = 'wastage' and unit_cost_minor is not null),
      'uncosted_wastage', (select count(*) from mv where movement_type = 'wastage' and unit_cost_minor is null),
      'purchases_minor', (select coalesce(round(sum(quantity * unit_cost_minor)), 0)::bigint from mv
                           where movement_type = 'purchase_receipt' and unit_cost_minor is not null),
      'expenses_minor', (select coalesce(sum(amount_minor), 0) from ex),
      'expenses', (select coalesce(jsonb_agg(jsonb_build_object('category', category, 'amount_minor', amt) order by amt desc), '[]'::jsonb)
                   from (select category, sum(amount_minor) amt from ex group by category) x)
    ) into r;
  end if;

  return r || jsonb_build_object('kind', p_kind, 'from', p_from, 'to', p_to, 'branches', to_jsonb(v_branches));
end $$;
revoke all on function public.report(uuid, text, uuid, date, date) from public, anon;
grant execute on function public.report(uuid, text, uuid, date, date) to authenticated;
revoke all on function app.permission_feature(text) from public;
