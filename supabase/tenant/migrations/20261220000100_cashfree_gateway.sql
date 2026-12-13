-- =============================================================================
-- Cashfree payment gateway, one Cashfree account per business.
--
-- Money goes straight from the customer to the business's own Cashfree
-- account; CafeOS never holds it. The business's App ID is stored here, its
-- Secret Key only as ciphertext in private.integration_secrets
-- ('cashfree.client_secret', encrypted by the app).
--
-- Trust rules:
--   * The amount of a gateway payment is copied from the order in the database
--     when the attempt starts. The browser never sends an amount.
--   * A payment becomes 'captured' only through apply_gateway_result(), which
--     the server calls with what it fetched from Cashfree's API (or from a
--     webhook whose signature it checked and then re-fetched). A browser
--     return/redirect is never proof of payment.
--   * Every state change is idempotent: repeated webhooks or page refreshes do
--     nothing new.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Settings. Staff with settings.manage can switch Cashfree on or off, but only
-- the server can record the credentials, after it has tested them against
-- Cashfree; the database refuses "on" until that has happened.
-- -----------------------------------------------------------------------------
alter table public.payment_settings
  add column cashfree_enabled      boolean not null default false,
  add column cashfree_environment  text not null default 'sandbox' check (cashfree_environment in ('sandbox', 'production')),
  add column cashfree_app_id       text check (cashfree_app_id is null or cashfree_app_id ~ '^[A-Za-z0-9_.-]{6,100}$'),
  add column cashfree_verified_at  timestamptz,
  add constraint payment_settings_cashfree_ready
    check (not cashfree_enabled or (cashfree_app_id is not null and cashfree_verified_at is not null));

revoke insert, update on public.payment_settings from authenticated;
grant insert (tenant_id, upi_enabled, upi_vpa, upi_payee_name, cashfree_enabled) on public.payment_settings to authenticated;
grant update (tenant_id, upi_enabled, upi_vpa, upi_payee_name, cashfree_enabled) on public.payment_settings to authenticated;

-- Server only: called after the server checked settings.manage for p_actor,
-- tested the App ID + Secret with Cashfree and stored the encrypted secret.
create or replace function public.set_cashfree_credentials(p_tenant uuid, p_app_id text, p_environment text, p_actor uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform set_config('app.actor_id', coalesce(p_actor::text, ''), true);
  perform set_config('app.actor_type', 'staff', true);
  insert into public.payment_settings (tenant_id, cashfree_app_id, cashfree_environment, cashfree_verified_at)
  values (p_tenant, p_app_id, p_environment, now())
  on conflict (tenant_id) do update
    set cashfree_app_id = excluded.cashfree_app_id,
        cashfree_environment = excluded.cashfree_environment,
        cashfree_verified_at = excluded.cashfree_verified_at;
end $$;

create or replace function public.clear_cashfree_credentials(p_tenant uuid, p_actor uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform set_config('app.actor_id', coalesce(p_actor::text, ''), true);
  perform set_config('app.actor_type', 'staff', true);
  update public.payment_settings
     set cashfree_enabled = false, cashfree_app_id = null, cashfree_verified_at = null
   where tenant_id = p_tenant;
end $$;

revoke all on function public.set_cashfree_credentials(uuid, text, text, uuid) from public, anon, authenticated;
revoke all on function public.clear_cashfree_credentials(uuid, uuid) from public, anon, authenticated;
grant execute on function public.set_cashfree_credentials(uuid, text, text, uuid) to service_role;
grant execute on function public.clear_cashfree_credentials(uuid, uuid) to service_role;

-- -----------------------------------------------------------------------------
-- Payments: the 'cashfree' provider. A Cashfree payment can only be captured
-- from a provider fetch or a verified webhook, never manually or by signature
-- of a browser callback.
-- -----------------------------------------------------------------------------
alter table public.payments drop constraint payments_provider_known;
alter table public.payments
  add constraint payments_provider_known check (provider in ('razorpay', 'upi_direct', 'cashfree')),
  add column provider_environment text check (provider_environment in ('sandbox', 'production')),
  add column checkout_session     text check (checkout_session is null or length(checkout_session) <= 1000),
  add column checkout_expires_at  timestamptz,
  add constraint payments_cashfree_env check (provider is distinct from 'cashfree' or provider_environment is not null),
  add constraint payments_cashfree_verified check (provider is distinct from 'cashfree'
                                                   or status not in ('captured', 'refunded', 'partially_refunded')
                                                   or verification_source in ('webhook', 'provider_fetch'));

create unique index payments_one_open_gateway on public.payments (order_id)
  where provider = 'cashfree' and status = 'created';

-- -----------------------------------------------------------------------------
-- Customer taps "Pay online" (server, service role only). Returns the open
-- attempt to reuse, or a new one priced from the order. The server then
-- creates the Cashfree order and stores its checkout session.
-- -----------------------------------------------------------------------------
create or replace function public.start_gateway_payment(p_tenant uuid, p_order_id uuid, p_order_key text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_order public.orders;
  v_ps    public.payment_settings;
  v_pay   public.payments;
  v_id    uuid;
begin
  select * into v_order from public.orders where tenant_id = p_tenant and id = p_order_id for update;
  if not found or v_order.idempotency_key <> p_order_key then
    raise exception 'order not found' using errcode = 'no_data_found';
  end if;
  select * into v_ps from public.payment_settings where tenant_id = p_tenant;
  if v_ps.tenant_id is null or not v_ps.cashfree_enabled then
    raise exception 'online payments are off' using errcode = 'P0001', hint = 'gateway_disabled';
  end if;
  if v_order.status in ('cancelled', 'refunded') or v_order.payment_status not in ('unpaid', 'failed')
     or v_order.total_minor <= 0 then
    raise exception 'order cannot take a payment' using errcode = 'P0001', hint = 'not_payable';
  end if;

  perform set_config('app.actor_type', 'customer', true);
  select * into v_pay from public.payments
   where order_id = p_order_id and provider = 'cashfree' and status = 'created' for update;
  if found then
    if v_pay.amount_minor = v_order.total_minor and v_pay.currency = v_order.currency
       and v_pay.provider_environment = v_ps.cashfree_environment
       and v_pay.checkout_session is not null and v_pay.checkout_expires_at > now() + interval '2 minutes' then
      return jsonb_build_object('reuse', true, 'payment_id', v_pay.id, 'provider_order_id', v_pay.provider_order_id,
                                'checkout_session', v_pay.checkout_session, 'environment', v_pay.provider_environment);
    end if;
    -- Stale attempt (expired, never got a session, or the order total changed).
    -- If the customer did pay on it after all, apply_gateway_result still
    -- records that money; it is never lost.
    update public.payments set status = 'failed', failure_code = 'superseded', failure_reason = 'Replaced by a new attempt'
     where id = v_pay.id;
  end if;

  v_id := gen_random_uuid();
  insert into public.payments (id, tenant_id, branch_id, order_id, method, provider, provider_order_id, provider_environment,
                               amount_minor, currency, status, idempotency_key)
  values (v_id, p_tenant, v_order.branch_id, p_order_id, 'other', 'cashfree', 'cafeos_' || replace(v_id::text, '-', ''),
          v_ps.cashfree_environment, v_order.total_minor, v_order.currency, 'created', 'cashfree:' || v_id);

  return jsonb_build_object(
    'reuse', false, 'payment_id', v_id, 'provider_order_id', 'cafeos_' || replace(v_id::text, '-', ''),
    'environment', v_ps.cashfree_environment, 'app_id', v_ps.cashfree_app_id,
    'amount_minor', v_order.total_minor, 'currency', v_order.currency, 'order_number', v_order.order_number,
    'customer_id', v_order.customer_id, 'customer_name', v_order.customer_name, 'customer_phone', v_order.customer_phone);
end $$;

create or replace function public.attach_gateway_session(p_tenant uuid, p_payment_id uuid, p_session text,
                                                         p_expires_at timestamptz, p_provider_ref text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.payments
     set checkout_session = p_session, checkout_expires_at = p_expires_at,
         provider_payload = jsonb_build_object('cf_order_id', p_provider_ref)
   where tenant_id = p_tenant and id = p_payment_id and provider = 'cashfree' and status = 'created';
  if not found then
    raise exception 'payment attempt not open' using errcode = 'P0001', hint = 'not_open';
  end if;
end $$;

-- The Cashfree order could not be created: close the attempt.
create or replace function public.abandon_gateway_payment(p_tenant uuid, p_payment_id uuid, p_reason text)
returns void language sql security definer set search_path = public, pg_temp as $$
  update public.payments set status = 'failed', failure_code = 'create_failed', failure_reason = left(p_reason, 300)
   where tenant_id = p_tenant and id = p_payment_id and provider = 'cashfree' and status = 'created'
$$;

revoke all on function public.start_gateway_payment(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.attach_gateway_session(uuid, uuid, text, timestamptz, text) from public, anon, authenticated;
revoke all on function public.abandon_gateway_payment(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.start_gateway_payment(uuid, uuid, text) to service_role;
grant execute on function public.attach_gateway_session(uuid, uuid, text, timestamptz, text) to service_role;
grant execute on function public.abandon_gateway_payment(uuid, uuid, text) to service_role;

-- -----------------------------------------------------------------------------
-- Apply what the server fetched from Cashfree (server, service role only).
--   p_outcome: 'paid' | 'failed' | 'pending'
--   p_source:  'provider_fetch' | 'webhook' (a webhook is only passed on after
--              its signature checked out AND the server re-fetched the order)
-- The amount must equal the attempt's amount, which was copied from the order.
-- Money that arrives for an order that is already paid or cancelled is kept
-- as a captured payment and flagged for a refund; it is never dropped.
-- -----------------------------------------------------------------------------
create or replace function public.apply_gateway_result(
  p_tenant uuid, p_provider_order_id text, p_outcome text, p_amount_minor bigint, p_currency text,
  p_provider_payment_id text, p_method text, p_source text, p_failure text, p_payload jsonb
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_pay   public.payments;
  v_order public.orders;
  v_method public.payment_method;
begin
  if p_outcome not in ('paid', 'failed', 'pending') or p_source not in ('provider_fetch', 'webhook') then
    raise exception 'bad gateway result' using errcode = '22023';
  end if;
  select * into v_pay from public.payments
   where tenant_id = p_tenant and provider = 'cashfree' and provider_order_id = p_provider_order_id for update;
  if not found then
    raise exception 'payment not found' using errcode = 'no_data_found';
  end if;
  perform set_config('app.actor_type', 'system', true);

  if p_outcome = 'pending' then
    return jsonb_build_object('payment_id', v_pay.id, 'result', 'pending', 'status', v_pay.status);
  end if;

  if p_outcome = 'failed' then
    if v_pay.status = 'created' then
      update public.payments set status = 'failed', failure_code = left(coalesce(p_failure, 'failed'), 40),
                                 failure_reason = 'Payment not completed at Cashfree'
       where id = v_pay.id;
    end if;
    return jsonb_build_object('payment_id', v_pay.id, 'result', 'failed');
  end if;

  -- paid
  if v_pay.status in ('captured', 'refunded', 'partially_refunded', 'authorized') then
    return jsonb_build_object('payment_id', v_pay.id, 'result', 'already');
  end if;

  if p_amount_minor is distinct from v_pay.amount_minor or p_currency is distinct from v_pay.currency then
    update public.payments
       set status = 'authorized', failure_code = 'amount_mismatch',
           failure_reason = format('Cashfree reported %s %s, expected %s %s', p_amount_minor, p_currency, v_pay.amount_minor, v_pay.currency),
           provider_payment_id = coalesce(p_provider_payment_id, provider_payment_id), provider_payload = p_payload
     where id = v_pay.id;
    perform app.write_audit(p_tenant, 'payment.amount_mismatch', 'payment', v_pay.id::text, null,
                            jsonb_build_object('reported_minor', p_amount_minor, 'expected_minor', v_pay.amount_minor,
                                               'currency', p_currency), v_pay.branch_id);
    return jsonb_build_object('payment_id', v_pay.id, 'result', 'mismatch');
  end if;

  v_method := case lower(coalesce(p_method, ''))
    when 'upi' then 'upi' when 'card' then 'card' when 'credit_card' then 'card' when 'debit_card' then 'card'
    when 'net_banking' then 'netbanking' when 'netbanking' then 'netbanking'
    when 'wallet' then 'wallet' when 'app' then 'wallet'
    else 'other' end;

  update public.payments
     set status = 'captured', verified_at = now(), verification_source = p_source, method = v_method,
         provider_payment_id = coalesce(p_provider_payment_id, provider_payment_id),
         provider_payload = p_payload, failure_code = null, failure_reason = null, checkout_session = null
   where id = v_pay.id;

  select * into v_order from public.orders where id = v_pay.order_id for update;
  if v_order.status not in ('cancelled', 'refunded') and v_order.payment_status in ('unpaid', 'failed', 'pending')
     and v_order.total_minor = v_pay.amount_minor then
    update public.payments set status = 'failed', failure_code = 'superseded', failure_reason = 'Paid online'
     where order_id = v_order.id and provider = 'upi_direct' and status = 'created';
    perform set_config('app.transition_reason', 'gateway_payment', true);
    update public.orders
       set payment_status = 'paid',
           status = case when status = 'pending_payment' then 'confirmed'::public.order_status else status end
     where id = v_order.id;
    perform app.write_audit(p_tenant, 'order.payment_captured', 'order', v_order.id::text, null,
                            jsonb_build_object('provider', 'cashfree', 'payment_id', v_pay.id, 'amount_minor', v_pay.amount_minor,
                                               'source', p_source), v_order.branch_id);
    return jsonb_build_object('payment_id', v_pay.id, 'result', 'captured', 'order_paid', true);
  end if;

  perform app.write_audit(p_tenant, 'payment.needs_refund', 'payment', v_pay.id::text, null,
                          jsonb_build_object('order_id', v_order.id, 'order_status', v_order.status,
                                             'order_payment_status', v_order.payment_status,
                                             'amount_minor', v_pay.amount_minor), v_order.branch_id);
  return jsonb_build_object('payment_id', v_pay.id, 'result', 'captured', 'order_paid', false, 'needs_refund', true);
end $$;

revoke all on function public.apply_gateway_result(uuid, text, text, bigint, text, text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.apply_gateway_result(uuid, text, text, bigint, text, text, text, text, text, jsonb) to service_role;

-- -----------------------------------------------------------------------------
-- Refunds of gateway payments. Staff ask (payments.refund, branch access); the
-- refunds_guard trigger stops refunds from ever adding up to more than the
-- payment, even when two people press the button at once. The server then
-- asks Cashfree and records the answer with set_refund_result().
-- -----------------------------------------------------------------------------
create or replace function public.request_gateway_refund(p_payment_id uuid, p_amount_minor bigint, p_reason text, p_key text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_pay public.payments;
  v_ref public.refunds;
begin
  select * into v_pay from public.payments where id = p_payment_id for update;
  if not found then
    raise exception 'payment not found' using errcode = 'no_data_found';
  end if;
  perform app.require(app.can_write(v_pay.tenant_id, 'payments.refund')
                      and app.has_branch_access(v_pay.tenant_id, v_pay.branch_id), 'Not allowed to refund payments', 'forbidden');
  perform app.require(v_pay.provider = 'cashfree' and v_pay.status in ('captured', 'partially_refunded'),
                      'Only captured online payments can be refunded here', 'not_refundable');
  if p_amount_minor is null or p_amount_minor <= 0 then
    perform app.bad_input('Refund amount must be more than zero', 'bad_amount');
  end if;
  if length(coalesce(btrim(p_reason), '')) not between 3 and 300 then
    perform app.bad_input('Give a reason (3 to 300 characters)', 'bad_reason');
  end if;
  if p_key is null or p_key !~ '^[A-Za-z0-9_-]{16,64}$' then
    perform app.bad_input('Missing request key', 'bad_key');
  end if;

  select * into v_ref from public.refunds where tenant_id = v_pay.tenant_id and idempotency_key = 'staff:' || p_key;
  if not found then
    perform set_config('app.actor_type', 'staff', true);
    insert into public.refunds (tenant_id, payment_id, order_id, amount_minor, reason, status, requested_by, idempotency_key)
    values (v_pay.tenant_id, v_pay.id, v_pay.order_id, p_amount_minor, btrim(p_reason), 'requested', auth.uid(), 'staff:' || p_key)
    returning * into v_ref;
    perform app.write_audit(v_pay.tenant_id, 'payment.refund_requested', 'refund', v_ref.id::text, null,
                            jsonb_build_object('payment_id', v_pay.id, 'amount_minor', p_amount_minor, 'reason', btrim(p_reason)),
                            v_pay.branch_id);
  end if;
  return jsonb_build_object('refund_id', v_ref.id, 'status', v_ref.status, 'amount_minor', v_ref.amount_minor,
                            'tenant_id', v_pay.tenant_id, 'provider_order_id', v_pay.provider_order_id,
                            'environment', v_pay.provider_environment, 'reason', v_ref.reason);
end $$;

revoke all on function public.request_gateway_refund(uuid, bigint, text, text) from public, anon;
grant execute on function public.request_gateway_refund(uuid, bigint, text, text) to authenticated;

--   p_outcome: 'processed' | 'processing' | 'failed' (from Cashfree's answer)
create or replace function public.set_refund_result(p_tenant uuid, p_refund_id uuid, p_outcome text,
                                                    p_provider_refund_id text, p_failure text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_ref   public.refunds;
  v_pay   public.payments;
  v_order public.orders;
  v_paid  bigint;
  v_back  bigint;
begin
  if p_outcome not in ('processed', 'processing', 'failed') then
    raise exception 'bad refund result' using errcode = '22023';
  end if;
  select * into v_ref from public.refunds where tenant_id = p_tenant and id = p_refund_id for update;
  if not found then
    raise exception 'refund not found' using errcode = 'no_data_found';
  end if;
  if v_ref.status in ('processed', 'failed') then
    return jsonb_build_object('refund_id', v_ref.id, 'status', v_ref.status, 'result', 'already');
  end if;
  perform set_config('app.actor_type', 'system', true);

  if p_outcome = 'processing' then
    update public.refunds set status = 'processing', provider_refund_id = coalesce(p_provider_refund_id, provider_refund_id)
     where id = v_ref.id;
    return jsonb_build_object('refund_id', v_ref.id, 'status', 'processing');
  end if;

  if p_outcome = 'failed' then
    update public.refunds set status = 'failed', failure_reason = left(coalesce(p_failure, 'Refund failed'), 300),
                              provider_refund_id = coalesce(p_provider_refund_id, provider_refund_id)
     where id = v_ref.id;
    perform app.write_audit(p_tenant, 'payment.refund_failed', 'refund', v_ref.id::text, null,
                            jsonb_build_object('reason', p_failure), null);
    return jsonb_build_object('refund_id', v_ref.id, 'status', 'failed');
  end if;

  update public.refunds set status = 'processed', processed_at = now(),
                            provider_refund_id = coalesce(p_provider_refund_id, provider_refund_id)
   where id = v_ref.id;
  update public.payments
     set refunded_minor = refunded_minor + v_ref.amount_minor,
         status = case when refunded_minor + v_ref.amount_minor >= amount_minor then 'refunded'::public.payment_status
                       else 'partially_refunded'::public.payment_status end
   where id = v_ref.payment_id
  returning * into v_pay;

  select coalesce(sum(amount_minor), 0), coalesce(sum(refunded_minor), 0) into v_paid, v_back
    from public.payments where order_id = v_ref.order_id and status in ('captured', 'partially_refunded', 'refunded');
  select * into v_order from public.orders where id = v_ref.order_id for update;
  perform set_config('app.transition_reason', 'refund', true);
  update public.orders
     set payment_status = case when v_back >= v_paid then 'refunded'::public.payment_state
                               else 'partially_refunded'::public.payment_state end,
         status = case when v_back >= v_paid and status in ('completed', 'cancelled') then 'refunded'::public.order_status
                       else status end
   where id = v_order.id;
  perform app.write_audit(p_tenant, 'payment.refunded', 'refund', v_ref.id::text, null,
                          jsonb_build_object('payment_id', v_pay.id, 'amount_minor', v_ref.amount_minor,
                                             'payment_status', v_pay.status), v_order.branch_id);
  return jsonb_build_object('refund_id', v_ref.id, 'status', 'processed', 'payment_status', v_pay.status);
end $$;

revoke all on function public.set_refund_result(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.set_refund_result(uuid, uuid, text, text, text) to service_role;
