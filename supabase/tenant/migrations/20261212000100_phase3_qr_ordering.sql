-- =============================================================================
-- Phase 3: customer QR ordering
--
-- Customers have no database login. The app server resolves the QR token,
-- loads the catalogue, prices the cart with src/domain/pricing (never with
-- browser-supplied prices) and calls public.create_qr_order with the
-- service role. This function then writes the order, its items, the table
-- session and the customer record in ONE transaction, idempotently.
--
-- No payment provider is connected yet (Phase 4), so QR orders are
-- "pay at the counter": they start as pending_payment / unpaid and stay out
-- of the kitchen until a staff member confirms them, unless the branch has
-- turned off branch_settings.cash_orders_require_staff.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- create_qr_order (service_role only)
-- -----------------------------------------------------------------------------
create or replace function public.create_qr_order(
  p_tenant          uuid,
  p_qr_token        text,
  p_idempotency_key text,
  p_order           jsonb,
  p_items           jsonb,
  p_consent         jsonb default '{}'::jsonb
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_qr        public.qr_codes;
  v_existing  public.orders;
  v_settings  public.branch_settings;
  v_tenant_ok boolean;
  v_order_id  uuid;
  v_number    integer;
  v_status    public.order_status;
  v_type      public.order_type;
  v_session   uuid;
  v_customer  uuid;
  v_phone     text := nullif(btrim(p_order->>'customer_phone'), '');
  v_name      text := nullif(btrim(p_order->>'customer_name'), '');
  v_item      jsonb;
  v_addon     jsonb;
  v_item_id   uuid;
  v_sum       bigint := 0;
begin
  if p_idempotency_key is null or p_idempotency_key !~ '^[A-Za-z0-9_-]{20,64}$' then
    raise exception 'invalid idempotency key' using errcode = 'check_violation';
  end if;

  -- Replays return the order created by the first attempt.
  select * into v_existing from public.orders where tenant_id = p_tenant and idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object('order_id', v_existing.id, 'order_number', v_existing.order_number,
                              'status', v_existing.status, 'created', false);
  end if;

  select exists (select 1 from public.tenants where id = p_tenant and status = 'active') into v_tenant_ok;
  if not v_tenant_ok then
    raise exception 'ordering unavailable' using errcode = 'P0001', hint = 'tenant_inactive';
  end if;

  select q.* into v_qr
    from public.qr_codes q
    join public.branches b on b.id = q.branch_id and b.is_active and b.deleted_at is null
    left join public.restaurant_tables t on t.id = q.table_id
   where q.tenant_id = p_tenant and q.token = p_qr_token and q.is_active
     and (q.kind <> 'table' or t.is_active);
  if not found then
    raise exception 'qr code not active' using errcode = 'P0001', hint = 'qr_inactive';
  end if;

  select * into v_settings from public.branch_settings where branch_id = v_qr.branch_id;
  if v_settings is null
     or (v_qr.kind = 'table' and not v_settings.accepts_qr_orders)
     or (v_qr.kind <> 'table' and not v_settings.accepts_takeaway) then
    raise exception 'branch is not taking QR orders' using errcode = 'P0001', hint = 'not_accepting';
  end if;

  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 50 then
    raise exception 'order needs between 1 and 50 lines' using errcode = 'check_violation';
  end if;
  -- Defence in depth: every product must be live in this tenant.
  if exists (
    select 1 from jsonb_array_elements(p_items) i
     where not exists (select 1 from public.products p
                        where p.tenant_id = p_tenant and p.id = (i->>'product_id')::uuid
                          and p.deleted_at is null and p.is_available)
  ) then
    raise exception 'product unavailable' using errcode = 'P0001', hint = 'product_unavailable';
  end if;

  v_type := case v_qr.kind when 'table' then 'dine_in' when 'takeaway' then 'takeaway' else 'counter' end::public.order_type;
  v_status := case when v_settings.cash_orders_require_staff then 'pending_payment' else 'confirmed' end::public.order_status;

  perform set_config('app.actor_type', 'customer', true);

  -- Customer (CRM) record, only when the customer gave a phone number.
  if v_phone is not null then
    insert into public.customers as c (tenant_id, name, phone)
    values (p_tenant, v_name, v_phone)
    on conflict (tenant_id, phone) where phone is not null and deleted_at is null
      do update set name = coalesce(c.name, excluded.name)
    returning id into v_customer;

    -- Consent ledger: record only what the customer actively ticked.
    -- An unticked box is not a revocation of an earlier opt-in.
    if coalesce((p_consent->>'whatsapp_transactional')::boolean, false) then
      insert into public.customer_consents (tenant_id, customer_id, channel, purpose, granted, source, evidence)
      values (p_tenant, v_customer, 'whatsapp', 'transactional', true, 'qr_checkout', coalesce(p_consent->'evidence', '{}'));
    end if;
    if coalesce((p_consent->>'whatsapp_marketing')::boolean, false) then
      insert into public.customer_consents (tenant_id, customer_id, channel, purpose, granted, source, evidence)
      values (p_tenant, v_customer, 'whatsapp', 'marketing', true, 'qr_checkout', coalesce(p_consent->'evidence', '{}'));
    end if;
  end if;

  -- Table session: join the open one or open a new one.
  if v_qr.kind = 'table' then
    select id into v_session from public.table_sessions where table_id = v_qr.table_id and status = 'open';
    if v_session is null then
      insert into public.table_sessions (tenant_id, branch_id, table_id)
      values (p_tenant, v_qr.branch_id, v_qr.table_id)
      on conflict (table_id) where status = 'open' do nothing
      returning id into v_session;
      if v_session is null then
        select id into v_session from public.table_sessions where table_id = v_qr.table_id and status = 'open';
      end if;
      update public.restaurant_tables set status = 'occupied' where id = v_qr.table_id and status = 'available';
    end if;
  end if;

  begin
    insert into public.orders (tenant_id, branch_id, order_type, source, status, payment_status,
                               table_id, table_session_id, qr_code_id, customer_id, customer_name, customer_phone, notes,
                               subtotal_minor, discount_minor, tax_minor, tax_inclusive, service_charge_minor,
                               delivery_charge_minor, round_off_minor, total_minor, idempotency_key)
    values (p_tenant, v_qr.branch_id, v_type, 'qr', v_status, 'unpaid',
            v_qr.table_id, v_session, v_qr.id, v_customer, v_name, v_phone, nullif(btrim(p_order->>'notes'), ''),
            (p_order->>'subtotal_minor')::bigint, coalesce((p_order->>'discount_minor')::bigint, 0),
            (p_order->>'tax_minor')::bigint, (p_order->>'tax_inclusive')::boolean,
            (p_order->>'service_charge_minor')::bigint, 0,
            coalesce((p_order->>'round_off_minor')::bigint, 0), (p_order->>'total_minor')::bigint, p_idempotency_key)
    returning id, order_number into v_order_id, v_number;
  exception when unique_violation then
    -- A concurrent request with the same key won the race.
    select * into v_existing from public.orders where tenant_id = p_tenant and idempotency_key = p_idempotency_key;
    if not found then raise; end if;
    return jsonb_build_object('order_id', v_existing.id, 'order_number', v_existing.order_number,
                              'status', v_existing.status, 'created', false);
  end;

  for v_item in select * from jsonb_array_elements(p_items) loop
    insert into public.order_items (tenant_id, order_id, product_id, variant_id, product_name, variant_name,
                                    unit_price_minor, quantity, addons_total_minor, line_subtotal_minor,
                                    discount_minor, tax_rate_bps, tax_minor, line_total_minor, notes, kitchen_station_id)
    values (p_tenant, v_order_id, (v_item->>'product_id')::uuid, nullif(v_item->>'variant_id', '')::uuid,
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

  if v_sum <> (p_order->>'subtotal_minor')::bigint then
    raise exception 'line subtotals do not add up to the order subtotal' using errcode = 'check_violation';
  end if;

  return jsonb_build_object('order_id', v_order_id, 'order_number', v_number, 'status', v_status, 'created', true);
end $$;

revoke all on function public.create_qr_order(uuid, text, text, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.create_qr_order(uuid, text, text, jsonb, jsonb, jsonb) to service_role;

-- -----------------------------------------------------------------------------
-- Staff confirms an unpaid ("pay at counter") order so it reaches the kitchen.
-- payment_status stays 'unpaid': this is NOT a payment confirmation.
-- -----------------------------------------------------------------------------
create or replace function public.confirm_unpaid_order(p_order_id uuid)
returns public.orders
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_order public.orders;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'order not found' using errcode = 'no_data_found';
  end if;
  if not app.can_write(v_order.tenant_id, 'orders.update_status')
     or not app.has_branch_access(v_order.tenant_id, v_order.branch_id) then
    raise exception 'not authorized to confirm orders' using errcode = 'insufficient_privilege';
  end if;
  if v_order.status <> 'pending_payment' or v_order.payment_status <> 'unpaid' then
    raise exception 'only unpaid orders waiting for confirmation can be confirmed' using errcode = 'check_violation';
  end if;

  perform set_config('app.actor_type', 'staff', true);
  perform set_config('app.transition_reason', 'pay_later', true);
  update public.orders set status = 'confirmed', handled_by = auth.uid() where id = p_order_id returning * into v_order;
  perform app.write_audit(v_order.tenant_id, 'order.confirm_unpaid', 'order', v_order.id::text,
                          null, jsonb_build_object('status', 'confirmed', 'payment_status', v_order.payment_status),
                          v_order.branch_id);
  return v_order;
end $$;

revoke all on function public.confirm_unpaid_order(uuid) from public, anon;
grant execute on function public.confirm_unpaid_order(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- Staff closes a table session ("clear table"). Refused while the table still
-- has orders that are neither finished nor cancelled.
-- -----------------------------------------------------------------------------
create or replace function public.close_table_session(p_table_id uuid)
returns void
-- Definer so the open-orders check sees every order of the session, whatever
-- the caller's orders.view permission; authority is checked explicitly below.
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_session public.table_sessions;
begin
  select * into v_session from public.table_sessions where table_id = p_table_id and status = 'open' for update;
  if not found then
    raise exception 'no open session for this table' using errcode = 'no_data_found';
  end if;
  if not app.can_write(v_session.tenant_id, 'tables.manage')
     or not app.has_branch_access(v_session.tenant_id, v_session.branch_id) then
    raise exception 'not authorized' using errcode = 'insufficient_privilege';
  end if;
  if exists (select 1 from public.orders o where o.table_session_id = v_session.id
              and o.status not in ('completed', 'cancelled', 'refunded')) then
    raise exception 'table still has open orders' using errcode = 'P0001', hint = 'open_orders';
  end if;
  update public.table_sessions set status = 'closed', closed_at = now() where id = v_session.id;
  update public.restaurant_tables set status = 'available' where id = p_table_id and status = 'occupied';
end $$;

revoke all on function public.close_table_session(uuid) from public, anon;
grant execute on function public.close_table_session(uuid) to authenticated;
