-- =============================================================================
-- Razorpay payment gateway, one Razorpay account per business.
--
-- Works exactly like Cashfree (20261220000100): money goes straight to the
-- business's own Razorpay account, the Key ID is stored here, the Key Secret
-- and the optional webhook secret only as ciphertext in
-- private.integration_secrets ('razorpay.key_secret', 'razorpay.webhook_secret').
--
-- A business uses one online gateway at a time: Cashfree or Razorpay.
--
-- Trust rules (unchanged):
--   * The attempt's amount is copied from the order in the database.
--   * A payment becomes 'captured' only through apply_gateway_result(), with
--     what the server fetched from the provider's API. The Razorpay Checkout
--     "success" callback in the browser is never proof of payment.
--   * Every state change is idempotent.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Settings
-- -----------------------------------------------------------------------------
alter table public.payment_settings
  add column razorpay_enabled     boolean not null default false,
  add column razorpay_key_id      text check (razorpay_key_id is null or razorpay_key_id ~ '^rzp_(test|live)_[A-Za-z0-9]{6,40}$'),
  add column razorpay_verified_at timestamptz,
  add constraint payment_settings_razorpay_ready
    check (not razorpay_enabled or (razorpay_key_id is not null and razorpay_verified_at is not null)),
  add constraint payment_settings_one_gateway check (not (cashfree_enabled and razorpay_enabled));

revoke insert, update on public.payment_settings from authenticated;
grant insert (tenant_id, upi_enabled, upi_vpa, upi_payee_name, cashfree_enabled, razorpay_enabled) on public.payment_settings to authenticated;
grant update (tenant_id, upi_enabled, upi_vpa, upi_payee_name, cashfree_enabled, razorpay_enabled) on public.payment_settings to authenticated;

-- Test keys (rzp_test_) are the sandbox, live keys (rzp_live_) production.
create or replace function app.razorpay_environment(p_key_id text) returns text
language sql immutable as $$
  select case when p_key_id like 'rzp_live_%' then 'production' else 'sandbox' end
$$;

-- Server only: called after the server checked settings.manage for p_actor,
-- tested the keys with Razorpay and stored the encrypted secret.
create or replace function public.set_razorpay_credentials(p_tenant uuid, p_key_id text, p_actor uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform set_config('app.actor_id', coalesce(p_actor::text, ''), true);
  perform set_config('app.actor_type', 'staff', true);
  insert into public.payment_settings (tenant_id, razorpay_key_id, razorpay_verified_at)
  values (p_tenant, p_key_id, now())
  on conflict (tenant_id) do update
    set razorpay_key_id = excluded.razorpay_key_id,
        razorpay_verified_at = excluded.razorpay_verified_at;
end $$;

create or replace function public.clear_razorpay_credentials(p_tenant uuid, p_actor uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform set_config('app.actor_id', coalesce(p_actor::text, ''), true);
  perform set_config('app.actor_type', 'staff', true);
  update public.payment_settings
     set razorpay_enabled = false, razorpay_key_id = null, razorpay_verified_at = null
   where tenant_id = p_tenant;
end $$;

revoke all on function public.set_razorpay_credentials(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.clear_razorpay_credentials(uuid, uuid) from public, anon, authenticated;
grant execute on function public.set_razorpay_credentials(uuid, text, uuid) to service_role;
grant execute on function public.clear_razorpay_credentials(uuid, uuid) to service_role;

-- -----------------------------------------------------------------------------
-- Payments: the 'razorpay' provider (already allowed by payments_provider_known).
-- provider_ref is the provider's own order id (Razorpay "order_…", Cashfree
-- cf_order_id); webhooks name it, so it is looked up there.
-- -----------------------------------------------------------------------------
alter table public.payments
  add column provider_ref text check (provider_ref is null or length(provider_ref) <= 100),
  add constraint payments_razorpay_env check (provider is distinct from 'razorpay' or provider_environment is not null),
  add constraint payments_razorpay_verified check (provider is distinct from 'razorpay'
                                                   or status not in ('captured', 'refunded', 'partially_refunded')
                                                   or verification_source in ('webhook', 'provider_fetch'));

create unique index payments_one_open_razorpay on public.payments (order_id)
  where provider = 'razorpay' and status = 'created';
create index payments_provider_ref on public.payments (tenant_id, provider, provider_ref) where provider_ref is not null;

-- -----------------------------------------------------------------------------
-- Customer taps "Pay online" (server only). Uses whichever gateway is on.
-- -----------------------------------------------------------------------------
create or replace function public.start_gateway_payment(p_tenant uuid, p_order_id uuid, p_order_key text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_order    public.orders;
  v_ps       public.payment_settings;
  v_pay      public.payments;
  v_id       uuid;
  v_provider text;
  v_env      text;
begin
  select * into v_order from public.orders where tenant_id = p_tenant and id = p_order_id for update;
  if not found or v_order.idempotency_key <> p_order_key then
    raise exception 'order not found' using errcode = 'no_data_found';
  end if;
  select * into v_ps from public.payment_settings where tenant_id = p_tenant;
  if v_ps.tenant_id is not null and v_ps.cashfree_enabled then
    v_provider := 'cashfree'; v_env := v_ps.cashfree_environment;
  elsif v_ps.tenant_id is not null and v_ps.razorpay_enabled then
    v_provider := 'razorpay'; v_env := app.razorpay_environment(v_ps.razorpay_key_id);
  else
    raise exception 'online payments are off' using errcode = 'P0001', hint = 'gateway_disabled';
  end if;
  if v_order.status in ('cancelled', 'refunded') or v_order.payment_status not in ('unpaid', 'failed')
     or v_order.total_minor <= 0 then
    raise exception 'order cannot take a payment' using errcode = 'P0001', hint = 'not_payable';
  end if;

  perform set_config('app.actor_type', 'customer', true);
  for v_pay in
    select * from public.payments
     where order_id = p_order_id and provider in ('cashfree', 'razorpay') and status = 'created' for update
  loop
    if v_pay.provider = v_provider and v_pay.amount_minor = v_order.total_minor and v_pay.currency = v_order.currency
       and v_pay.provider_environment = v_env
       and v_pay.checkout_session is not null and v_pay.checkout_expires_at > now() + interval '2 minutes' then
      return jsonb_build_object('reuse', true, 'provider', v_provider, 'payment_id', v_pay.id,
                                'provider_order_id', v_pay.provider_order_id, 'checkout_session', v_pay.checkout_session,
                                'environment', v_pay.provider_environment, 'amount_minor', v_pay.amount_minor,
                                'currency', v_pay.currency, 'order_number', v_order.order_number,
                                'key_id', case when v_provider = 'razorpay' then v_ps.razorpay_key_id end,
                                'customer_name', v_order.customer_name, 'customer_phone', v_order.customer_phone);
    end if;
    -- Stale attempt (expired, no session, total changed, or the business
    -- switched gateway). Money paid on it later is still recorded.
    update public.payments set status = 'failed', failure_code = 'superseded', failure_reason = 'Replaced by a new attempt'
     where id = v_pay.id;
  end loop;

  v_id := gen_random_uuid();
  insert into public.payments (id, tenant_id, branch_id, order_id, method, provider, provider_order_id, provider_environment,
                               amount_minor, currency, status, idempotency_key)
  values (v_id, p_tenant, v_order.branch_id, p_order_id, 'other', v_provider, 'cafeos_' || replace(v_id::text, '-', ''),
          v_env, v_order.total_minor, v_order.currency, 'created', v_provider || ':' || v_id);

  return jsonb_build_object(
    'reuse', false, 'provider', v_provider, 'payment_id', v_id, 'provider_order_id', 'cafeos_' || replace(v_id::text, '-', ''),
    'environment', v_env,
    'app_id', case when v_provider = 'cashfree' then v_ps.cashfree_app_id end,
    'key_id', case when v_provider = 'razorpay' then v_ps.razorpay_key_id end,
    'amount_minor', v_order.total_minor, 'currency', v_order.currency, 'order_number', v_order.order_number,
    'customer_id', v_order.customer_id, 'customer_name', v_order.customer_name, 'customer_phone', v_order.customer_phone);
end $$;

create or replace function public.attach_gateway_session(p_tenant uuid, p_payment_id uuid, p_session text,
                                                         p_expires_at timestamptz, p_provider_ref text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.payments
     set checkout_session = p_session, checkout_expires_at = p_expires_at, provider_ref = p_provider_ref,
         provider_payload = case when provider = 'cashfree' then jsonb_build_object('cf_order_id', p_provider_ref)
                                 else jsonb_build_object('razorpay_order_id', p_provider_ref) end
   where tenant_id = p_tenant and id = p_payment_id and provider in ('cashfree', 'razorpay') and status = 'created';
  if not found then
    raise exception 'payment attempt not open' using errcode = 'P0001', hint = 'not_open';
  end if;
end $$;

create or replace function public.abandon_gateway_payment(p_tenant uuid, p_payment_id uuid, p_reason text)
returns void language sql security definer set search_path = public, pg_temp as $$
  update public.payments set status = 'failed', failure_code = 'create_failed', failure_reason = left(p_reason, 300)
   where tenant_id = p_tenant and id = p_payment_id and provider in ('cashfree', 'razorpay') and status = 'created'
$$;

revoke all on function public.start_gateway_payment(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.attach_gateway_session(uuid, uuid, text, timestamptz, text) from public, anon, authenticated;
revoke all on function public.abandon_gateway_payment(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.start_gateway_payment(uuid, uuid, text) to service_role;
grant execute on function public.attach_gateway_session(uuid, uuid, text, timestamptz, text) to service_role;
grant execute on function public.abandon_gateway_payment(uuid, uuid, text) to service_role;

-- -----------------------------------------------------------------------------
-- Apply what the server fetched from the provider (server only). Same rules as
-- before, now for either gateway; provider_order_id ("cafeos_" + uuid) is
-- unique across both.
-- -----------------------------------------------------------------------------
create or replace function public.apply_gateway_result(
  p_tenant uuid, p_provider_order_id text, p_outcome text, p_amount_minor bigint, p_currency text,
  p_provider_payment_id text, p_method text, p_source text, p_failure text, p_payload jsonb
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_pay    public.payments;
  v_order  public.orders;
  v_method public.payment_method;
  v_name   text;
begin
  if p_outcome not in ('paid', 'failed', 'pending') or p_source not in ('provider_fetch', 'webhook') then
    raise exception 'bad gateway result' using errcode = '22023';
  end if;
  select * into v_pay from public.payments
   where tenant_id = p_tenant and provider in ('cashfree', 'razorpay') and provider_order_id = p_provider_order_id for update;
  if not found then
    raise exception 'payment not found' using errcode = 'no_data_found';
  end if;
  v_name := initcap(v_pay.provider);
  perform set_config('app.actor_type', 'system', true);

  if p_outcome = 'pending' then
    return jsonb_build_object('payment_id', v_pay.id, 'result', 'pending', 'status', v_pay.status);
  end if;

  if p_outcome = 'failed' then
    if v_pay.status = 'created' then
      update public.payments set status = 'failed', failure_code = left(coalesce(p_failure, 'failed'), 40),
                                 failure_reason = format('Payment not completed at %s', v_name)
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
           failure_reason = format('%s reported %s %s, expected %s %s', v_name, p_amount_minor, p_currency, v_pay.amount_minor, v_pay.currency),
           provider_payment_id = coalesce(p_provider_payment_id, provider_payment_id), provider_payload = p_payload
     where id = v_pay.id;
    perform app.write_audit(p_tenant, 'payment.amount_mismatch', 'payment', v_pay.id::text, null,
                            jsonb_build_object('provider', v_pay.provider, 'reported_minor', p_amount_minor,
                                               'expected_minor', v_pay.amount_minor, 'currency', p_currency), v_pay.branch_id);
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
                            jsonb_build_object('provider', v_pay.provider, 'payment_id', v_pay.id, 'amount_minor', v_pay.amount_minor,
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
-- Refunds: staff may refund captured Razorpay payments too. The answer also
-- names the provider and its payment id, which Razorpay refunds need.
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
  perform app.require(v_pay.provider in ('cashfree', 'razorpay') and v_pay.status in ('captured', 'partially_refunded'),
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
                            'tenant_id', v_pay.tenant_id, 'provider', v_pay.provider,
                            'provider_order_id', v_pay.provider_order_id, 'provider_payment_id', v_pay.provider_payment_id,
                            'environment', v_pay.provider_environment, 'reason', v_ref.reason);
end $$;

revoke all on function public.request_gateway_refund(uuid, bigint, text, text) from public, anon;
grant execute on function public.request_gateway_refund(uuid, bigint, text, text) to authenticated;
