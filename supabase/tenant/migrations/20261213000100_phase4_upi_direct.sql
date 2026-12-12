-- =============================================================================
-- Phase 4: payments without a gateway ("direct UPI") + staff-recorded payments
--
-- The customer pays the business's own UPI ID from their UPI app. Nothing in
-- this flow can prove that money arrived: a customer pressing "I've paid" is
-- only a CLAIM. A payment becomes 'captured' (and the order 'paid') only when
-- a staff member with payments.record_manual confirms they received it.
-- A payment gateway (Razorpay, Cashfree, …) can later add automatic,
-- server-verified payments through the existing provider columns.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Tenant payment settings. The UPI ID is shown to customers, so it is not a
-- secret, but changing it would redirect money: writes need settings.manage
-- and every change is audited.
-- -----------------------------------------------------------------------------
create table public.payment_settings (
  tenant_id        uuid primary key references public.tenants(id) on delete cascade,
  upi_enabled      boolean not null default false,
  upi_vpa          text check (upi_vpa is null or upi_vpa ~ '^[A-Za-z0-9._-]{2,64}@[A-Za-z][A-Za-z0-9.-]{1,64}$'),
  upi_payee_name   text check (upi_payee_name is null or length(upi_payee_name) between 2 and 50),
  updated_at       timestamptz not null default now(),
  check (not upi_enabled or (upi_vpa is not null and upi_payee_name is not null))
);
create trigger payment_settings_touch before update on public.payment_settings
  for each row execute function app.touch_updated_at();
create trigger payment_settings_audit after insert or update or delete on public.payment_settings
  for each row execute function app.audit_row_change();

alter table public.payment_settings enable row level security;
alter table public.payment_settings force row level security;
create policy payment_settings_read on public.payment_settings for select to authenticated
  using (app.is_tenant_member(tenant_id));
create policy payment_settings_insert on public.payment_settings for insert to authenticated
  with check (app.can_write(tenant_id, 'settings.manage'));
create policy payment_settings_update on public.payment_settings for update to authenticated
  using (app.can_write(tenant_id, 'settings.manage')) with check (app.can_write(tenant_id, 'settings.manage'));
grant select, insert, update on public.payment_settings to authenticated;

-- -----------------------------------------------------------------------------
-- Payments: allow the 'upi_direct' provider and staff-recorded payments of any
-- method, and keep the customer's claim details.
-- -----------------------------------------------------------------------------
do $$
declare c record;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.payments'::regclass and contype = 'c'
              and (pg_get_constraintdef(oid) like '%provider = ''razorpay''%'
                   or pg_get_constraintdef(oid) like '%provider IS NOT NULL%')
  loop
    execute format('alter table public.payments drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.payments
  add constraint payments_provider_known check (provider in ('razorpay', 'upi_direct')),
  -- every payment either comes from a provider or was recorded by staff
  add constraint payments_has_source check (provider is not null or verification_source = 'manual'
                                            or method in ('cash', 'manual', 'other')),
  -- a direct UPI payment can only be captured by a staff confirmation
  add constraint payments_upi_direct_manual check (provider is distinct from 'upi_direct'
                                                   or status <> 'captured' or verification_source = 'manual'),
  add column customer_reference text check (customer_reference is null or customer_reference ~ '^[A-Za-z0-9]{6,35}$'),
  add column claimed_at timestamptz;

create unique index payments_one_open_claim on public.payments (order_id)
  where provider = 'upi_direct' and status = 'created';

-- -----------------------------------------------------------------------------
-- Customer says "I've paid by UPI" (server, service role only). Records an
-- unverified claim and marks the order's payment as pending staff review.
-- -----------------------------------------------------------------------------
create or replace function public.claim_upi_payment(
  p_tenant uuid, p_order_id uuid, p_order_key text, p_reference text default null
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_order public.orders;
  v_enabled boolean;
  v_claim uuid;
begin
  select * into v_order from public.orders where tenant_id = p_tenant and id = p_order_id for update;
  if not found or v_order.idempotency_key <> p_order_key then
    raise exception 'order not found' using errcode = 'no_data_found';
  end if;
  select upi_enabled into v_enabled from public.payment_settings where tenant_id = p_tenant;
  if not coalesce(v_enabled, false) then
    raise exception 'upi payments are off' using errcode = 'P0001', hint = 'upi_disabled';
  end if;
  if v_order.status in ('cancelled', 'refunded') or v_order.payment_status not in ('unpaid', 'failed', 'pending') then
    raise exception 'order cannot take a payment' using errcode = 'P0001', hint = 'not_payable';
  end if;

  perform set_config('app.actor_type', 'customer', true);
  select id into v_claim from public.payments where order_id = p_order_id and provider = 'upi_direct' and status = 'created';
  if v_claim is null then
    insert into public.payments (tenant_id, branch_id, order_id, method, provider, amount_minor, currency, status,
                                 idempotency_key, customer_reference, claimed_at)
    values (p_tenant, v_order.branch_id, p_order_id, 'upi', 'upi_direct', v_order.total_minor, v_order.currency, 'created',
            'upi-claim:' || p_order_id || ':' || extract(epoch from clock_timestamp())::bigint,
            nullif(upper(btrim(p_reference)), ''), now())
    returning id into v_claim;
  else
    update public.payments set customer_reference = coalesce(nullif(upper(btrim(p_reference)), ''), customer_reference),
                               claimed_at = now()
     where id = v_claim;
  end if;
  update public.orders set payment_status = 'pending' where id = p_order_id and payment_status <> 'pending';
  return jsonb_build_object('payment_id', v_claim);
end $$;

revoke all on function public.claim_upi_payment(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.claim_upi_payment(uuid, uuid, text, text) to service_role;

-- -----------------------------------------------------------------------------
-- Staff records that the full amount was received (cash, UPI, card terminal).
-- A matching open UPI claim is captured; any other open claim is closed.
-- An order still waiting for confirmation is confirmed (it is now paid).
-- -----------------------------------------------------------------------------
create or replace function public.record_order_payment(p_order_id uuid, p_method public.payment_method)
returns public.orders
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_order public.orders;
  v_claim uuid;
  v_payment uuid;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'order not found' using errcode = 'no_data_found';
  end if;
  if not app.can_write(v_order.tenant_id, 'payments.record_manual')
     or not app.has_branch_access(v_order.tenant_id, v_order.branch_id) then
    raise exception 'not authorized to record payments' using errcode = 'insufficient_privilege';
  end if;
  if p_method not in ('cash', 'upi', 'card') then
    raise exception 'unsupported method %', p_method using errcode = 'check_violation';
  end if;
  if v_order.status in ('cancelled', 'refunded') or v_order.payment_status not in ('unpaid', 'pending', 'failed') then
    raise exception 'order is not awaiting payment' using errcode = 'check_violation';
  end if;

  perform set_config('app.actor_type', 'staff', true);
  select id into v_claim from public.payments
   where order_id = p_order_id and provider = 'upi_direct' and status = 'created' for update;

  if v_claim is not null and p_method = 'upi' then
    update public.payments set status = 'captured', verification_source = 'manual', verified_at = now(),
                               recorded_by = auth.uid()
     where id = v_claim returning id into v_payment;
  else
    if v_claim is not null then
      update public.payments set status = 'failed', failure_code = 'superseded',
                                 failure_reason = 'Paid by another method', recorded_by = auth.uid()
       where id = v_claim;
    end if;
    insert into public.payments (tenant_id, branch_id, order_id, method, provider, amount_minor, currency, status,
                                 verification_source, verified_at, recorded_by, idempotency_key)
    values (v_order.tenant_id, v_order.branch_id, p_order_id, p_method, null, v_order.total_minor, v_order.currency,
            'captured', 'manual', now(), auth.uid(), 'staff:' || p_order_id || ':' || extract(epoch from clock_timestamp())::bigint)
    returning id into v_payment;
  end if;

  perform set_config('app.transition_reason', 'payment_recorded', true);
  update public.orders
     set payment_status = 'paid',
         status = case when status = 'pending_payment' then 'confirmed'::public.order_status else status end,
         handled_by = coalesce(handled_by, auth.uid())
   where id = p_order_id
  returning * into v_order;

  perform app.write_audit(v_order.tenant_id, 'order.payment_recorded', 'order', v_order.id::text, null,
                          jsonb_build_object('method', p_method, 'amount_minor', v_order.total_minor, 'payment_id', v_payment),
                          v_order.branch_id);
  return v_order;
end $$;

revoke all on function public.record_order_payment(uuid, public.payment_method) from public, anon;
grant execute on function public.record_order_payment(uuid, public.payment_method) to authenticated;

-- -----------------------------------------------------------------------------
-- Staff could not find the customer's UPI payment.
-- -----------------------------------------------------------------------------
create or replace function public.reject_upi_claim(p_order_id uuid, p_reason text)
returns public.orders
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_order public.orders;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'order not found' using errcode = 'no_data_found';
  end if;
  if not app.can_write(v_order.tenant_id, 'payments.record_manual')
     or not app.has_branch_access(v_order.tenant_id, v_order.branch_id) then
    raise exception 'not authorized' using errcode = 'insufficient_privilege';
  end if;
  if coalesce(btrim(p_reason), '') = '' then
    raise exception 'a reason is required' using errcode = 'check_violation';
  end if;
  perform set_config('app.actor_type', 'staff', true);
  update public.payments set status = 'failed', failure_code = 'not_received', failure_reason = left(btrim(p_reason), 300),
                             recorded_by = auth.uid()
   where order_id = p_order_id and provider = 'upi_direct' and status = 'created';
  if not found then
    raise exception 'no payment claim to reject' using errcode = 'check_violation';
  end if;
  update public.orders set payment_status = 'failed' where id = p_order_id returning * into v_order;
  perform app.write_audit(v_order.tenant_id, 'order.payment_claim_rejected', 'order', v_order.id::text, null,
                          jsonb_build_object('reason', p_reason), v_order.branch_id);
  return v_order;
end $$;

revoke all on function public.reject_upi_claim(uuid, text) from public, anon;
grant execute on function public.reject_upi_claim(uuid, text) to authenticated;

-- -----------------------------------------------------------------------------
-- "Confirm · pay later" also works after a UPI claim was rejected (the customer
-- pays at the counter instead). An open claim must be checked first.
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
  if v_order.status <> 'pending_payment' or v_order.payment_status not in ('unpaid', 'failed') then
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
