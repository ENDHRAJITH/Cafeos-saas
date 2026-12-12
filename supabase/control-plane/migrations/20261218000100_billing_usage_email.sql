-- =============================================================================
-- Phase 9: platform billing, usage snapshots and transactional email outbox.
--
-- No payment gateway is connected. Invoices are issued automatically from the
-- subscription's price snapshot; a billing user marks them paid after the money
-- has actually arrived (bank transfer / UPI to the platform), with a reference.
-- Unpaid → past due (grace period) → service limited (tenant read-only).
-- =============================================================================

create table public.platform_settings (
  id                    boolean primary key default true check (id),
  seller_name           text not null default 'CafeOS' check (length(seller_name) between 2 and 120),
  seller_address        text check (length(seller_address) <= 500),
  seller_gstin          text check (seller_gstin is null or seller_gstin ~ '^[0-9A-Z]{15}$'),
  support_email         citext,
  invoice_prefix        text not null default 'INV' check (invoice_prefix ~ '^[A-Z0-9]{2,10}$'),
  tax_bps               integer not null default 0 check (tax_bps between 0 and 5000),  -- e.g. 1800 = 18% GST; set by the platform
  tax_label             text not null default 'GST' check (length(tax_label) between 1 and 20),
  invoice_due_days      integer not null default 7 check (invoice_due_days between 0 and 60),
  payment_instructions  text check (length(payment_instructions) <= 2000),
  updated_by            uuid references public.platform_users(id),
  updated_at            timestamptz not null default now()
);
insert into public.platform_settings default values;
create trigger platform_settings_touch before update on public.platform_settings
  for each row execute function cp.touch_updated_at();

alter table public.platform_invoices
  add column tax_bps            integer not null default 0 check (tax_bps between 0 and 5000),
  add column description        text,
  add column plan_name          text,
  add column billing_cycle      text check (billing_cycle in ('monthly', 'annual')),
  add column payment_method     text check (payment_method in ('bank_transfer', 'upi', 'cash', 'card', 'cheque', 'other')),
  add column payment_reference  text check (length(payment_reference) <= 120),
  add column recorded_by        uuid references public.platform_users(id),
  add column void_reason        text check (length(void_reason) <= 300),
  add column updated_at         timestamptz not null default now(),
  add constraint platform_invoices_paid_check check (status <> 'paid' or (paid_at is not null and payment_method is not null)),
  add constraint platform_invoices_void_check check (status <> 'void' or void_reason is not null);
create trigger platform_invoices_touch before update on public.platform_invoices
  for each row execute function cp.touch_updated_at();
-- One invoice per subscription period (re-running billing never double-bills).
create unique index platform_invoices_one_per_period on public.platform_invoices (subscription_id, period_start)
  where status <> 'void';
create index platform_invoices_open on public.platform_invoices (due_at) where status = 'open';

alter table public.tenant_subscriptions
  add column needs_sync      boolean not null default false,  -- data plane must be told (features / read-only)
  add column last_synced_at  timestamptz;
create index tenant_subscriptions_needs_sync on public.tenant_subscriptions (updated_at) where needs_sync;

create table private.invoice_counters (period text primary key, last_value integer not null);

create table public.email_outbox (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid references public.tenants(id) on delete cascade,
  kind             text not null check (kind in ('invoice_issued', 'payment_received', 'payment_overdue', 'service_limited')),
  dedupe_key       text not null unique,
  recipient        citext not null,
  payload          jsonb not null default '{}'::jsonb,
  status           text not null default 'queued' check (status in ('queued', 'sent', 'failed', 'skipped')),
  attempts         integer not null default 0,
  next_attempt_at  timestamptz not null default now(),
  provider_id      text,
  last_error       text check (length(last_error) <= 500),
  created_at       timestamptz not null default now(),
  sent_at          timestamptz
);
create index email_outbox_due on public.email_outbox (next_attempt_at) where status = 'queued';

alter table public.platform_settings enable row level security;
alter table public.platform_settings force row level security;
alter table public.email_outbox enable row level security;
alter table public.email_outbox force row level security;
create policy platform_settings_read on public.platform_settings for select to authenticated using (cp.platform_role() is not null);
create policy platform_settings_write on public.platform_settings for update to authenticated
  using (cp.has_platform_role('super_admin', 'billing')) with check (cp.has_platform_role('super_admin', 'billing'));
create policy email_outbox_read on public.email_outbox for select to authenticated using (cp.platform_role() is not null);
revoke all on public.platform_settings, public.email_outbox from anon, authenticated;
grant select, update on public.platform_settings to authenticated;
grant select on public.email_outbox to authenticated;
grant all on public.platform_settings, public.email_outbox to service_role;

-- -----------------------------------------------------------------------------
-- Helpers
-- -----------------------------------------------------------------------------
create or replace function cp.cycle_interval(p_cycle text) returns interval language sql immutable as $$
  select case p_cycle when 'annual' then interval '1 year' else interval '1 month' end
$$;

create or replace function cp.next_invoice_number(p_at timestamptz) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_prefix text; v_period text := to_char(p_at at time zone 'UTC', 'YYYYMM'); v_n integer;
begin
  select invoice_prefix into v_prefix from public.platform_settings;
  insert into private.invoice_counters (period, last_value) values (v_period, 1)
  on conflict (period) do update set last_value = private.invoice_counters.last_value + 1
  returning last_value into v_n;
  return coalesce(v_prefix, 'INV') || '-' || v_period || '-' || lpad(v_n::text, 4, '0');
end $$;

create or replace function cp.queue_email(p_tenant uuid, p_kind text, p_key text, p_payload jsonb)
returns void language sql security definer set search_path = public, pg_temp as $$
  insert into public.email_outbox (tenant_id, kind, dedupe_key, recipient, payload)
  select t.id, p_kind, p_key, t.owner_email, p_payload from public.tenants t where t.id = p_tenant
  on conflict (dedupe_key) do nothing
$$;

-- Issues the invoice for one subscription period (nothing for a free price). Idempotent.
create or replace function cp.issue_invoice(p_sub uuid, p_start timestamptz, p_end timestamptz)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare s record; ps public.platform_settings; v_tax bigint; v_id uuid;
begin
  select ts.*, sp.name as plan_name into s from public.tenant_subscriptions ts
    join public.subscription_plans sp on sp.id = ts.plan_id where ts.id = p_sub;
  if s.price_minor <= 0 then return null; end if;
  select * into ps from public.platform_settings;
  v_tax := (s.price_minor * ps.tax_bps + 5000) / 10000;
  insert into public.platform_invoices (tenant_id, subscription_id, number, status, subtotal_minor, tax_minor, total_minor, currency,
                                        tax_bps, period_start, period_end, due_at, description, plan_name, billing_cycle)
  values (s.tenant_id, s.id, cp.next_invoice_number(p_start), 'open', s.price_minor, v_tax, s.price_minor + v_tax, s.currency,
          ps.tax_bps, p_start, p_end, p_start + make_interval(days => ps.invoice_due_days),
          s.plan_name || ' plan (' || s.billing_cycle || ')', s.plan_name, s.billing_cycle)
  on conflict (subscription_id, period_start) where status <> 'void' do nothing
  returning id into v_id;
  if v_id is not null then
    perform cp.queue_email(s.tenant_id, 'invoice_issued', 'invoice:' || v_id || ':issued', jsonb_build_object('invoice_id', v_id));
  end if;
  return v_id;
end $$;

-- After a payment / void: a past-due or limited subscription becomes active again
-- when nothing is overdue any more.
create or replace function cp.restore_if_settled(p_sub uuid) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare s public.tenant_subscriptions;
begin
  select * into s from public.tenant_subscriptions where id = p_sub for update;
  if s.status not in ('past_due', 'grace', 'suspended') then return false; end if;
  if exists (select 1 from public.platform_invoices where subscription_id = p_sub and status = 'open' and due_at < now()) then
    return false;
  end if;
  if s.status = 'suspended' and exists (select 1 from public.tenant_subscriptions
       where tenant_id = s.tenant_id and id <> s.id and status in ('trialing', 'active', 'past_due', 'grace')) then
    return false;   -- a newer subscription already took over
  end if;
  update public.tenant_subscriptions
     set status = 'active', grace_ends_at = null, needs_sync = needs_sync or s.status = 'suspended'
   where id = p_sub;
  return true;
end $$;

-- -----------------------------------------------------------------------------
-- The billing run (cron, daily). Returns counts.
-- -----------------------------------------------------------------------------
create or replace function public.cp_run_billing(p_now timestamptz default now())
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s record; v_inv uuid; v_grace integer;
  v_trials int := 0; v_renewed int := 0; v_cancelled int := 0; v_overdue int := 0; v_limited int := 0; v_issued int := 0;
begin
  -- 1. Trials that ended: the first paid period starts.
  for s in select * from public.tenant_subscriptions
            where status = 'trialing' and coalesce(trial_ends_at, current_period_end) <= p_now for update skip locked loop
    update public.tenant_subscriptions
       set status = 'active', current_period_start = coalesce(s.trial_ends_at, s.current_period_end),
           current_period_end = coalesce(s.trial_ends_at, s.current_period_end) + cp.cycle_interval(s.billing_cycle)
     where id = s.id;
    v_inv := cp.issue_invoice(s.id, coalesce(s.trial_ends_at, s.current_period_end),
                              coalesce(s.trial_ends_at, s.current_period_end) + cp.cycle_interval(s.billing_cycle));
    v_trials := v_trials + 1; v_issued := v_issued + (v_inv is not null)::int;
  end loop;

  -- 2. Periods that ended: renew (and invoice) or cancel. One period per run.
  for s in select * from public.tenant_subscriptions
            where status in ('active', 'past_due', 'grace') and current_period_end <= p_now for update skip locked loop
    if s.cancel_at_period_end then
      update public.tenant_subscriptions set status = 'cancelled', cancelled_at = p_now, needs_sync = true where id = s.id;
      v_cancelled := v_cancelled + 1;
    else
      update public.tenant_subscriptions
         set current_period_start = s.current_period_end,
             current_period_end = s.current_period_end + cp.cycle_interval(s.billing_cycle)
       where id = s.id;
      v_inv := cp.issue_invoice(s.id, s.current_period_end, s.current_period_end + cp.cycle_interval(s.billing_cycle));
      v_renewed := v_renewed + 1; v_issued := v_issued + (v_inv is not null)::int;
    end if;
  end loop;

  -- 3. Overdue invoices start the grace period.
  for s in select ts.id, ts.tenant_id, i.id as invoice_id, i.due_at, sp.grace_period_days
             from public.tenant_subscriptions ts
             join public.subscription_plans sp on sp.id = ts.plan_id
             join lateral (select id, due_at from public.platform_invoices
                            where subscription_id = ts.id and status = 'open' and due_at < p_now
                            order by due_at limit 1) i on true
            where ts.status = 'active' loop
    update public.tenant_subscriptions
       set status = 'past_due', grace_ends_at = s.due_at + make_interval(days => s.grace_period_days)
     where id = s.id;
    perform cp.queue_email(s.tenant_id, 'payment_overdue', 'invoice:' || s.invoice_id || ':overdue', jsonb_build_object('invoice_id', s.invoice_id));
    v_overdue := v_overdue + 1;
  end loop;

  -- 4. Grace over and still unpaid: service limited (the data plane goes read-only).
  for s in select ts.id, ts.tenant_id from public.tenant_subscriptions ts
            where ts.status = 'past_due' and ts.grace_ends_at <= p_now
              and exists (select 1 from public.platform_invoices i where i.subscription_id = ts.id and i.status = 'open' and i.due_at < p_now)
  loop
    update public.tenant_subscriptions set status = 'suspended', needs_sync = true where id = s.id;
    perform cp.queue_email(s.tenant_id, 'service_limited', 'subscription:' || s.id || ':limited:' || to_char(p_now, 'YYYYMMDD'), '{}'::jsonb);
    v_limited := v_limited + 1;
  end loop;

  return jsonb_build_object('trials_ended', v_trials, 'renewed', v_renewed, 'cancelled', v_cancelled,
                            'invoices_issued', v_issued, 'overdue', v_overdue, 'limited', v_limited);
end $$;

create or replace function public.cp_mark_invoice_paid(p_invoice uuid, p_method text, p_reference text, p_actor uuid, p_paid_at timestamptz default now())
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.platform_invoices; v_restored boolean := false;
begin
  select * into i from public.platform_invoices where id = p_invoice for update;
  if not found then raise exception 'invoice not found' using errcode = 'P0002'; end if;
  if i.status not in ('open', 'draft') then
    raise exception 'only open invoices can be marked paid' using errcode = 'check_violation', hint = 'invoice_not_open';
  end if;
  if p_paid_at > now() + interval '1 day' then
    raise exception 'payment date is in the future' using errcode = 'check_violation', hint = 'bad_date';
  end if;
  update public.platform_invoices
     set status = 'paid', paid_at = p_paid_at, payment_method = p_method, payment_reference = nullif(btrim(p_reference), ''),
         recorded_by = p_actor
   where id = p_invoice;
  perform cp.queue_email(i.tenant_id, 'payment_received', 'invoice:' || i.id || ':paid', jsonb_build_object('invoice_id', i.id));
  if i.subscription_id is not null then v_restored := cp.restore_if_settled(i.subscription_id); end if;
  return jsonb_build_object('tenant_id', i.tenant_id, 'restored', v_restored);
end $$;

create or replace function public.cp_void_invoice(p_invoice uuid, p_reason text, p_actor uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.platform_invoices; v_restored boolean := false;
begin
  select * into i from public.platform_invoices where id = p_invoice for update;
  if not found then raise exception 'invoice not found' using errcode = 'P0002'; end if;
  if i.status not in ('open', 'draft') then
    raise exception 'only open invoices can be voided' using errcode = 'check_violation', hint = 'invoice_not_open';
  end if;
  if nullif(btrim(p_reason), '') is null then
    raise exception 'a reason is required' using errcode = 'check_violation', hint = 'reason_required';
  end if;
  update public.platform_invoices set status = 'void', void_reason = btrim(p_reason), recorded_by = p_actor where id = p_invoice;
  if i.subscription_id is not null then v_restored := cp.restore_if_settled(i.subscription_id); end if;
  return jsonb_build_object('tenant_id', i.tenant_id, 'restored', v_restored);
end $$;

-- Plan change: takes effect now for features; the new price applies from the next invoice.
create or replace function public.cp_change_plan(p_tenant uuid, p_plan uuid, p_cycle text)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_sub uuid; p public.subscription_plans; v_price bigint;
begin
  if p_cycle not in ('monthly', 'annual') then raise exception 'bad cycle' using errcode = 'check_violation', hint = 'bad_cycle'; end if;
  select * into p from public.subscription_plans where id = p_plan and is_active;
  if not found then raise exception 'plan not available' using errcode = 'check_violation', hint = 'plan_inactive'; end if;
  v_price := case p_cycle when 'annual' then p.price_annual_minor else p.price_monthly_minor end;
  if v_price is null then raise exception 'plan has no % price', p_cycle using errcode = 'check_violation', hint = 'no_price'; end if;
  select id into v_sub from public.tenant_subscriptions
   where tenant_id = p_tenant and status in ('trialing', 'active', 'past_due', 'grace') for update;
  if v_sub is null then
    raise exception 'tenant has no live subscription' using errcode = 'check_violation', hint = 'no_subscription';
  end if;
  update public.tenant_subscriptions
     set plan_id = p.id, billing_cycle = p_cycle, price_minor = v_price, currency = p.currency, needs_sync = true
   where id = v_sub;
  return v_sub;
end $$;

-- Email worker claim (SKIP LOCKED; the lease is the next_attempt_at bump).
create or replace function public.cp_claim_emails(p_limit integer default 20)
returns setof public.email_outbox language sql security definer set search_path = public, pg_temp as $$
  update public.email_outbox e
     set attempts = attempts + 1, next_attempt_at = now() + interval '5 minutes'
   where e.id in (select id from public.email_outbox where status = 'queued' and next_attempt_at <= now()
                   order by next_attempt_at limit greatest(1, least(p_limit, 100)) for update skip locked)
  returning e.*
$$;

revoke execute on all functions in schema cp from public;
revoke all on function public.cp_run_billing(timestamptz), public.cp_mark_invoice_paid(uuid, text, text, uuid, timestamptz),
  public.cp_void_invoice(uuid, text, uuid), public.cp_change_plan(uuid, uuid, text), public.cp_claim_emails(integer)
  from public, anon, authenticated;
grant execute on function public.cp_run_billing(timestamptz), public.cp_mark_invoice_paid(uuid, text, text, uuid, timestamptz),
  public.cp_void_invoice(uuid, text, uuid), public.cp_change_plan(uuid, uuid, text), public.cp_claim_emails(integer)
  to service_role;
grant execute on function cp.platform_role(), cp.has_platform_role(public.platform_role[]) to authenticated, service_role;
