-- =============================================================================
-- Phase 7: offers & coupons, loyalty points (credits), customer tracking by mobile
--
-- * Coupons get a code (customer types it) or are "offers" (auto_apply: applied
--   by themselves, best one wins). Optional days/time window (happy hour),
--   channel (QR / POS), first-order-only and usage limits.
-- * Loyalty: points are earned when an order is completed AND paid, and can be
--   redeemed at the POS (a cashier verifies the customer). Every change is a row
--   in the loyalty_transactions ledger; balances follow the ledger.
-- * Every order discount must be explained by a coupon and/or points (deferred
--   constraint trigger), and is re-validated here inside the order transaction:
--   the app server's numbers are checked, not trusted.
-- * Cancelling an order gives back redeemed points and frees the coupon use.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Coupons / offers
-- -----------------------------------------------------------------------------
alter table public.coupons
  add column description      text check (length(description) <= 300),
  add column auto_apply       boolean not null default false,
  add column channels         text[] not null default '{qr,pos}',
  add column first_order_only boolean not null default false,
  add column valid_days       smallint[],
  add column valid_from       time,
  add column valid_to         time,
  add constraint coupons_channels_ok check (cardinality(channels) > 0 and channels <@ array['qr', 'pos']),
  add constraint coupons_days_ok check (valid_days is null or (cardinality(valid_days) > 0 and valid_days <@ array[0,1,2,3,4,5,6]::smallint[])),
  add constraint coupons_window_ok check ((valid_from is null) = (valid_to is null) and (valid_from is null or valid_from <> valid_to)),
  add constraint coupons_name_ok check (length(name) between 2 and 80);

-- -----------------------------------------------------------------------------
-- Orders: which promotions explain the discount
-- -----------------------------------------------------------------------------
-- (coupon_id and loyalty_points_redeemed exist since the base schema)
alter table public.orders
  add column coupon_discount_minor   bigint not null default 0 check (coupon_discount_minor >= 0),
  add column loyalty_discount_minor  bigint not null default 0 check (loyalty_discount_minor >= 0);

-- Checked at commit: an order's discount must equal its coupon + points discount.
create or replace function app.orders_discount_explained() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare o public.orders;
begin
  select * into o from public.orders where id = new.id;
  if found and o.discount_minor <> o.coupon_discount_minor + o.loyalty_discount_minor then
    raise exception 'order discount is not backed by a coupon or points' using errcode = 'check_violation', hint = 'promotion_mismatch';
  end if;
  return null;
end $$;
create constraint trigger orders_discount_explained after insert on public.orders
  deferrable initially deferred for each row execute function app.orders_discount_explained();

-- Same rounding as the app (src/domain/money.ts applyBps: half-up).
create or replace function app.coupon_amount(p_kind public.discount_kind, p_value integer, p_max bigint, p_subtotal bigint)
returns bigint language sql immutable as $$
  select case when p_kind = 'flat' then least(p_value::bigint, p_subtotal)
              else least(coalesce(p_max, t.x), t.x, p_subtotal) end
  from (select (p_subtotal * p_value + 5000) / 10000 as x) t
$$;

-- Why a coupon can't be used right now (null = it can). Usage limits count live
-- (not reversed) redemptions; p_exclude_order is the order being created.
create or replace function app.coupon_problem(
  c public.coupons, p_branch uuid, p_channel text, p_subtotal bigint,
  p_customer uuid, p_has_phone boolean, p_exclude_order uuid, p_at timestamptz
) returns text language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tz text; v_local timestamp; v_t time; v_used integer;
begin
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
revoke all on function app.coupon_problem(public.coupons, uuid, text, bigint, uuid, boolean, uuid, timestamptz) from public, anon, authenticated;

-- Server-side quote for checkout / POS: the code's status (or the best offer),
-- the offers on now, and the customer's points. Read-only. Service role only.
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
    'loyalty', case when v_ls.tenant_id is null or not v_ls.is_enabled then null else jsonb_build_object(
        'point_value_minor', v_ls.point_value_minor, 'min_redeem_points', v_ls.min_redeem_points,
        'max_redeem_pct_bps', v_ls.max_redeem_pct_bps, 'points_per_100_minor', v_ls.points_per_100_minor) end
  );
end $$;
revoke all on function public.quote_promotions(uuid, uuid, text, bigint, text, text) from public, anon, authenticated;
grant execute on function public.quote_promotions(uuid, uuid, text, bigint, text, text) to service_role;

-- -----------------------------------------------------------------------------
-- Loyalty helpers
-- -----------------------------------------------------------------------------
create or replace function app.ensure_loyalty_account(p_tenant uuid, p_customer uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  insert into public.loyalty_accounts (tenant_id, customer_id) values (p_tenant, p_customer)
  on conflict (tenant_id, customer_id) do nothing;
  select id into v_id from public.loyalty_accounts where tenant_id = p_tenant and customer_id = p_customer for update;
  return v_id;
end $$;
revoke all on function app.ensure_loyalty_account(uuid, uuid) from public, anon, authenticated;

-- Applies and re-validates the coupon / points on a just-created order.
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
    if not found or not ls.is_enabled or ls.point_value_minor = 0 then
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
revoke all on function app.apply_promotions(uuid, uuid, uuid, integer, text) from public, anon, authenticated;

-- Completed + paid: customer stats and points earned. Cancelled / refunded:
-- give back used points, free the coupon use, take back earned points.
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
    if found and ls.is_enabled and ls.points_per_100_minor > 0 then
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
create trigger orders_loyalty_hook after update of status, payment_status on public.orders
  for each row execute function app.orders_loyalty_hook();

-- Staff adjustment (goodwill, correction). loyalty.manage; audited.
create or replace function public.adjust_loyalty_points(p_customer uuid, p_points integer, p_note text)
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tenant uuid; v_acct uuid; v_bal integer;
begin
  select tenant_id into v_tenant from public.customers where id = p_customer and deleted_at is null;
  if v_tenant is null or not app.can_write(v_tenant, 'loyalty.manage') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_points = 0 or abs(p_points) > 100000 then
    raise exception 'points must be between -100000 and 100000 and not zero' using errcode = 'check_violation';
  end if;
  if length(btrim(coalesce(p_note, ''))) < 3 or length(p_note) > 200 then
    raise exception 'a reason is required' using errcode = 'check_violation';
  end if;
  v_acct := app.ensure_loyalty_account(v_tenant, p_customer);
  select points_balance into v_bal from public.loyalty_accounts where id = v_acct;
  if v_bal + p_points < 0 then
    raise exception 'balance would go below zero' using errcode = 'check_violation', hint = 'points_insufficient';
  end if;
  insert into public.loyalty_transactions (tenant_id, account_id, kind, points, balance_after, source_key, note, created_by)
  values (v_tenant, v_acct, 'adjust', p_points, 0, 'adjust:' || gen_random_uuid(), btrim(p_note), auth.uid())
  returning balance_after into v_bal;
  perform app.write_audit(v_tenant, 'loyalty.adjusted', 'customer', p_customer::text, null,
                          jsonb_build_object('points', p_points, 'note', btrim(p_note), 'balance_after', v_bal));
  return v_bal;
end $$;
revoke all on function public.adjust_loyalty_points(uuid, integer, text) from public, anon;
grant execute on function public.adjust_loyalty_points(uuid, integer, text) to authenticated;

-- -----------------------------------------------------------------------------
-- Order creation with promotions. The phase 5 POS function now stores the
-- order discount (it was always 0); the wrappers validate it.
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
            (p_order->>'subtotal_minor')::bigint, coalesce((p_order->>'discount_minor')::bigint, 0),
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

create or replace function public.create_qr_order_v2(
  p_tenant uuid, p_qr_token text, p_idempotency_key text, p_order jsonb, p_items jsonb, p_consent jsonb,
  p_coupon uuid default null
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare r jsonb;
begin
  r := public.create_qr_order(p_tenant, p_qr_token, p_idempotency_key, p_order, p_items, p_consent);
  if (r->>'created')::boolean then
    perform app.apply_promotions(p_tenant, (r->>'order_id')::uuid, p_coupon, 0, 'qr');
  end if;
  return r;
end $$;
revoke all on function public.create_qr_order_v2(uuid, text, text, jsonb, jsonb, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.create_qr_order_v2(uuid, text, text, jsonb, jsonb, jsonb, uuid) to service_role;

drop function public.create_pos_order_v2(uuid, uuid, uuid, text, jsonb, jsonb, jsonb);
create or replace function public.create_pos_order_v2(
  p_tenant uuid, p_actor uuid, p_branch uuid, p_idempotency_key text, p_order jsonb, p_items jsonb,
  p_payments jsonb default '[]'::jsonb, p_coupon uuid default null, p_points integer default 0
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r jsonb;
begin
  perform set_config('app.pos_whatsapp_consent',
                     case when coalesce((p_order->>'whatsapp_consent')::boolean, false)
                               and nullif(btrim(p_order->>'customer_phone'), '') is not null then 'on' else 'off' end, true);
  r := public.create_pos_order(p_tenant, p_actor, p_branch, p_idempotency_key, p_order, p_items, p_payments);
  if (r->>'created')::boolean then
    perform app.apply_promotions(p_tenant, (r->>'order_id')::uuid, p_coupon, coalesce(p_points, 0), 'pos');
  end if;
  return r;
end $$;
revoke all on function public.create_pos_order_v2(uuid, uuid, uuid, text, jsonb, jsonb, jsonb, uuid, integer) from public, anon, authenticated;
grant execute on function public.create_pos_order_v2(uuid, uuid, uuid, text, jsonb, jsonb, jsonb, uuid, integer) to service_role;

-- The bare functions can't record promotions, so they no longer accept a discount.
-- (The deferred check above rejects any order whose discount isn't explained.)

-- -----------------------------------------------------------------------------
-- Saner loyalty defaults: 5 points per ₹100, 1 point = ₹1 (5% back), redeem up
-- to 50% of a bill from 50 points. The old default (1 point per ₹1) would give
-- 100% back if switched on without changes. Only untouched, switched-off rows move.
-- -----------------------------------------------------------------------------
alter table public.loyalty_settings alter column points_per_100_minor set default 0.05;
alter table public.loyalty_settings alter column min_redeem_points set default 50;
update public.loyalty_settings set points_per_100_minor = 0.05, min_redeem_points = 50
 where not is_enabled and points_per_100_minor = 1 and min_redeem_points = 0;
alter table public.loyalty_settings add constraint loyalty_settings_sane
  check (points_per_100_minor <= 1 and point_value_minor <= 10000);
