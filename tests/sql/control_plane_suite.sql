-- Control-plane test suite (run after supabase-stub.sql + control-plane migrations)
set client_min_messages = warning;

create schema tst;
grant usage on schema tst to authenticated, anon;
create function tst.expect_error(p_sql text, p_state text, p_label text) returns void language plpgsql as $$
begin
  begin execute p_sql;
  exception when others then
    if sqlstate = p_state then raise warning 'PASS  %', p_label; return; end if;
    raise exception 'FAIL  %: expected SQLSTATE % but got % (%)', p_label, p_state, sqlstate, sqlerrm;
  end;
  raise exception 'FAIL  %: expected SQLSTATE % but statement succeeded', p_label, p_state;
end $$;
create function tst.eq(p_actual numeric, p_expected numeric, p_label text) returns void language plpgsql as $$
begin
  if p_actual is distinct from p_expected then raise exception 'FAIL  %: expected % got %', p_label, p_expected, p_actual; end if;
  raise warning 'PASS  %', p_label;
end $$;
grant execute on all functions in schema tst to authenticated, anon;

insert into auth.users (id, email) values
  ('90000000-0000-0000-0000-000000000001', 'root@cafeos.test'),
  ('90000000-0000-0000-0000-000000000002', 'support@cafeos.test'),
  ('90000000-0000-0000-0000-000000000003', 'random@example.test');
insert into public.platform_users (id, email, role) values
  ('90000000-0000-0000-0000-000000000001', 'root@cafeos.test', 'super_admin'),
  ('90000000-0000-0000-0000-000000000002', 'support@cafeos.test', 'support');

insert into public.tenants (id, slug, display_name, owner_name, owner_email, requested_plan_id)
select '7e000000-0000-0000-0000-000000000001', 'cafe-a', 'Cafe A', 'Owner A', 'a@example.test', id
from public.subscription_plans where code = 'starter';

select tst.expect_error($$insert into public.tenants (slug, display_name, owner_name, owner_email) values ('admin', 'X', 'Y', 'z@z.test')$$,
  '23514', 'reserved slugs are rejected');
select tst.expect_error($$insert into public.tenants (slug, display_name, owner_name, owner_email) values ('Cafe_A!', 'X', 'Y', 'z@z.test')$$,
  '23514', 'invalid slug format rejected');
select tst.expect_error($$insert into public.tenants (slug, display_name, owner_name, owner_email) values ('cafe-a', 'Another Cafe', 'Y', 'z@z.test')$$,
  '23505', 'duplicate slug rejected');
select tst.expect_error($$update public.tenants set status = 'rejected' where slug = 'cafe-a'$$,
  '23514', 'rejection requires a reason');

-- Provisioning job leasing
insert into public.provisioning_jobs (tenant_id, target_model, steps)
values ('7e000000-0000-0000-0000-000000000001', 'shared', array['allocate_data_plane','bootstrap_tenant','invite_owner','activate']);
select tst.expect_error($$insert into public.provisioning_jobs (tenant_id, target_model, steps)
  values ('7e000000-0000-0000-0000-000000000001', 'shared', array['x'])$$, '23505', 'only one open provisioning job per tenant');
do $$ begin
  perform tst.eq((select count(*) from public.claim_provisioning_job('worker-1', 60)), 1, 'worker leases the due job');
  perform tst.eq((select count(*) from public.claim_provisioning_job('worker-2', 60)), 0, 'a leased job is not handed to a second worker');
  update public.provisioning_jobs set locked_until = now() - interval '1 second';
  perform tst.eq((select count(*) from public.claim_provisioning_job('worker-2', 60)), 1, 'expired lease (crashed worker) is reclaimable');
  perform tst.eq((select attempts from public.provisioning_jobs limit 1), 0, 'leasing does not consume the failure budget');
  perform tst.eq((select count(*) from public.provisioning_jobs where status = 'in_progress' and locked_by = 'worker-2'), 1,
                 'claimed job moves to in_progress and records the worker');
end $$;

-- Subscriptions
insert into public.tenant_subscriptions (tenant_id, plan_id, status, billing_cycle, price_minor, currency, current_period_start, current_period_end)
select '7e000000-0000-0000-0000-000000000001', id, 'trialing', 'monthly', 0, 'INR', now(), now() + interval '14 days'
from public.subscription_plans where code = 'starter';
select tst.expect_error($$insert into public.tenant_subscriptions (tenant_id, plan_id, status, billing_cycle, price_minor, currency, current_period_start, current_period_end)
  select '7e000000-0000-0000-0000-000000000001', id, 'active', 'monthly', 0, 'INR', now(), now() + interval '30 days'
  from public.subscription_plans where code = 'starter'$$, '23505', 'only one live subscription per tenant');

select tst.expect_error($$insert into public.support_access_grants (tenant_id, platform_user_id, reason, expires_at, created_by)
  values ('7e000000-0000-0000-0000-000000000001', '90000000-0000-0000-0000-000000000002', 'investigating order sync issue',
          now() + interval '3 days', '90000000-0000-0000-0000-000000000001')$$,
  '23514', 'support access is capped at 24 hours');

insert into public.platform_audit_logs (actor_type, action) values ('system', 'test');
select tst.expect_error($$delete from public.platform_audit_logs$$, 'P0001', 'platform audit log is append-only');

-- RLS
begin;
set local role anon;
do $$ begin
  perform tst.eq((select count(*) from public.subscription_plans), 3, 'anon can read the public plan catalogue');
end $$;
select tst.expect_error($$select count(*) from public.tenants$$, '42501', 'anon cannot read tenants');
rollback;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"90000000-0000-0000-0000-000000000003","aal":"aal2"}', true);
do $$ begin
  perform tst.eq((select count(*) from public.tenants), 0, 'non-platform user sees no tenants');
end $$;
select tst.expect_error($$select count(*) from private.secrets$$, '42501', 'secrets schema is not accessible to API roles');
rollback;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"90000000-0000-0000-0000-000000000002","aal":"aal2"}', true);
do $$
declare n int;
begin
  perform tst.eq((select count(*) from public.tenants), 1, 'support staff can read tenant directory');
  update public.subscription_plans set price_monthly_minor = 1;
  get diagnostics n = row_count;
  perform tst.eq(n, 0, 'support staff cannot change plan prices');
end $$;
rollback;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"90000000-0000-0000-0000-000000000001","aal":"aal2"}', true);
do $$
declare n int;
begin
  update public.subscription_plans set price_monthly_minor = 99900 where code = 'starter';
  get diagnostics n = row_count;
  perform tst.eq(n, 1, 'super admin can change plan prices');
end $$;
select tst.expect_error($$select * from public.claim_provisioning_job('evil', 60)$$, '42501',
  'platform users cannot call worker-only functions directly');
rollback;

-- Service RPCs
do $$ begin
  perform tst.eq((select count(*) filter (where public.cp_rate_limit_hit('register:1.2.3.4', 3600, 3)) from generate_series(1, 5)), 3,
                 'rate limiter allows exactly the configured number of hits per window');
  perform public.cp_put_secret('platform', null, 'x', 'v1');
  perform public.cp_put_secret('platform', null, 'x', 'v2');
  perform tst.eq((select count(*) from private.secrets where name = 'x'), 1, 'secret upsert replaces (no duplicates)');
  perform tst.eq((select count(*) from private.secrets where name = 'x' and ciphertext = 'v2' and rotated_at is not null), 1,
                 'secret rotation recorded');
end $$;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"90000000-0000-0000-0000-000000000001","aal":"aal2"}', true);
select tst.expect_error($$select public.cp_get_secret(gen_random_uuid())$$, '42501', 'even super admins cannot read secrets via the API');
rollback;

-- -----------------------------------------------------------------------------
-- Phase 9: billing, invoices, email outbox
-- -----------------------------------------------------------------------------
create function tst.eq(p_actual text, p_expected text, p_label text) returns void language plpgsql as $$
begin
  if p_actual is distinct from p_expected then raise exception 'FAIL  %: expected % got %', p_label, p_expected, p_actual; end if;
  raise warning 'PASS  %', p_label;
end $$;
create function tst.eq(p_actual boolean, p_expected boolean, p_label text) returns void language plpgsql as $$
begin
  if p_actual is distinct from p_expected then raise exception 'FAIL  %: expected % got %', p_label, p_expected, p_actual; end if;
  raise warning 'PASS  %', p_label;
end $$;
create function tst.expect_hint(p_sql text, p_hint text, p_label text) returns void language plpgsql as $$
declare v_hint text;
begin
  begin execute p_sql;
  exception when others then
    get stacked diagnostics v_hint = pg_exception_hint;
    if v_hint = p_hint then raise warning 'PASS  %', p_label; return; end if;
    raise exception 'FAIL  %: expected hint % but got % (%)', p_label, p_hint, v_hint, sqlerrm;
  end;
  raise exception 'FAIL  %: expected hint % but statement succeeded', p_label, p_hint;
end $$;
create table tst.t0 as select now() as t;   -- the suite's "now"
create function tst.at(p_days numeric) returns timestamptz language sql as $$ select t + make_interval(secs => p_days * 86400) from tst.t0 $$;
create function tst.sub_b() returns public.tenant_subscriptions language sql as $$
  select * from public.tenant_subscriptions where tenant_id = '7e000000-0000-0000-0000-000000000002' order by created_at desc limit 1 $$;
grant execute on all functions in schema tst to authenticated, anon;

update public.platform_settings set tax_bps = 1800, seller_name = 'CafeOS Test', payment_instructions = 'UPI: cafeos@bank';
insert into public.tenants (id, slug, display_name, owner_name, owner_email, requested_plan_id)
select '7e000000-0000-0000-0000-000000000002', 'cafe-b', 'Cafe B', 'Owner B', 'b@example.test', id
from public.subscription_plans where code = 'professional';
insert into public.tenant_subscriptions (tenant_id, plan_id, status, billing_cycle, price_minor, currency, trial_ends_at, current_period_start, current_period_end)
select '7e000000-0000-0000-0000-000000000002', id, 'trialing', 'monthly', 100000, 'INR', tst.at(14), tst.at(0), tst.at(14)
from public.subscription_plans where code = 'professional';

do $$
declare r jsonb; i public.platform_invoices;
begin
  r := public.cp_run_billing(tst.at(1));
  perform tst.eq((r->>'invoices_issued')::int, 0, 'billing: nothing to do during the trial');
  perform tst.eq((tst.sub_b()).status::text, 'trialing', 'billing: still trialing');

  r := public.cp_run_billing(tst.at(15));
  perform tst.eq((r->>'trials_ended')::int, 2, 'billing: both trials ended');
  perform tst.eq((r->>'invoices_issued')::int, 1, 'billing: only the paid plan is invoiced (free plan is not)');
  perform tst.eq((tst.sub_b()).status::text, 'active', 'billing: subscription active after the trial');
  perform tst.eq((tst.sub_b()).current_period_start = tst.at(14), true, 'billing: first period starts when the trial ended');
  select * into i from public.platform_invoices where tenant_id = '7e000000-0000-0000-0000-000000000002';
  perform tst.eq(i.subtotal_minor, 100000, 'invoice: price from the subscription snapshot');
  perform tst.eq(i.tax_minor, 18000, 'invoice: tax from platform settings (18%)');
  perform tst.eq(i.total_minor, 118000, 'invoice: total = subtotal + tax');
  perform tst.eq(i.number ~ '^INV-[0-9]{6}-0001$', true, 'invoice: numbered per month');
  perform tst.eq(i.due_at = tst.at(21), true, 'invoice: due after the configured days');
  perform tst.eq((select count(*) from public.email_outbox where kind = 'invoice_issued' and recipient = 'b@example.test'), 1, 'email: invoice queued for the owner');

  r := public.cp_run_billing(tst.at(15));
  perform tst.eq((select count(*) from public.platform_invoices), 1, 'billing: re-running issues nothing twice');

  r := public.cp_run_billing(tst.at(22));
  perform tst.eq((r->>'overdue')::int, 1, 'billing: unpaid after the due date is overdue');
  perform tst.eq((tst.sub_b()).status::text, 'past_due', 'billing: subscription past due (grace period)');
  perform tst.eq((tst.sub_b()).grace_ends_at = tst.at(28), true, 'billing: grace = plan grace days after the due date');
  perform tst.eq((tst.sub_b()).needs_sync, false, 'billing: grace keeps the service on');
  perform tst.eq((select count(*) from public.email_outbox where kind = 'payment_overdue'), 1, 'email: overdue reminder queued');

  r := public.cp_run_billing(tst.at(29));
  perform tst.eq((r->>'limited')::int, 1, 'billing: grace over → service limited');
  perform tst.eq((tst.sub_b()).status::text, 'suspended', 'billing: subscription limited');
  perform tst.eq((tst.sub_b()).needs_sync, true, 'billing: data plane must be told (read-only)');
  r := public.cp_run_billing(tst.at(29));
  perform tst.eq((select count(*) from public.email_outbox where kind = 'service_limited'), 1, 'email: one "service limited" email per day');
end $$;

-- Manual payment
select tst.expect_hint($$select public.cp_mark_invoice_paid((select id from public.platform_invoices limit 1), 'upi', 'UTR123',
  '90000000-0000-0000-0000-000000000001', now() + interval '3 days')$$, 'bad_date', 'payment date can''t be in the future');
do $$
declare r jsonb;
begin
  update public.tenant_subscriptions set needs_sync = false where tenant_id = '7e000000-0000-0000-0000-000000000002';
  r := public.cp_mark_invoice_paid((select id from public.platform_invoices limit 1), 'upi', ' UTR123 ', '90000000-0000-0000-0000-000000000001');
  perform tst.eq((r->>'restored')::boolean, true, 'paid: limited subscription restored');
  perform tst.eq((tst.sub_b()).status::text, 'active', 'paid: subscription active again');
  perform tst.eq((tst.sub_b()).needs_sync, true, 'paid: data plane must be re-enabled');
  perform tst.eq((select payment_reference from public.platform_invoices limit 1), 'UTR123', 'paid: reference stored (trimmed)');
  perform tst.eq((select count(*) from public.email_outbox where kind = 'payment_received'), 1, 'email: receipt queued');
end $$;
select tst.expect_hint($$select public.cp_mark_invoice_paid((select id from public.platform_invoices limit 1), 'upi', 'x',
  '90000000-0000-0000-0000-000000000001')$$, 'invoice_not_open', 'an invoice can''t be paid twice');
select tst.expect_error($$update public.platform_invoices set status = 'paid', paid_at = null$$, '23514', 'paid invoices need a payment date and method');

-- Renewal, void
do $$
declare r jsonb; v_id uuid;
begin
  r := public.cp_run_billing((tst.sub_b()).current_period_end + interval '1 hour');
  perform tst.eq((r->>'renewed')::int, 2, 'renewal: both periods rolled (free and paid)');
  perform tst.eq((select count(*) from public.platform_invoices where status = 'open'), 1, 'renewal: next invoice issued');
  perform tst.eq((select number from public.platform_invoices where status = 'open') ~ '-000[12]$', true, 'renewal: numbering continues');
  select id into v_id from public.platform_invoices where status = 'open';
  r := public.cp_run_billing((select due_at from public.platform_invoices where id = v_id) + interval '1 day');
  perform tst.eq((tst.sub_b()).status::text, 'past_due', 'renewal: unpaid renewal goes past due');
  r := public.cp_void_invoice(v_id, 'Goodwill credit', '90000000-0000-0000-0000-000000000001');
  perform tst.eq((tst.sub_b()).status::text, 'active', 'void: nothing overdue any more → active');
end $$;
select tst.expect_hint($$select public.cp_void_invoice((select id from public.platform_invoices where status = 'paid' limit 1), 'x',
  '90000000-0000-0000-0000-000000000001')$$, 'invoice_not_open', 'a paid invoice can''t be voided');

-- Plan change
do $$ begin
  perform public.cp_change_plan('7e000000-0000-0000-0000-000000000002', (select id from public.subscription_plans where code = 'enterprise'), 'annual');
  perform tst.eq((select code from public.subscription_plans where id = (tst.sub_b()).plan_id), 'enterprise', 'plan change: new plan');
  perform tst.eq((tst.sub_b()).billing_cycle, 'annual', 'plan change: new cycle');
  perform tst.eq((tst.sub_b()).price_minor, (select price_annual_minor from public.subscription_plans where code = 'enterprise'), 'plan change: price snapshot from the plan');
end $$;
update public.subscription_plans set is_active = false where code = 'starter';
select tst.expect_hint($$select public.cp_change_plan('7e000000-0000-0000-0000-000000000002', (select id from public.subscription_plans where code = 'starter'), 'monthly')$$,
  'plan_inactive', 'plan change: inactive plans can''t be chosen');
update public.subscription_plans set is_active = true where code = 'starter';

-- Email worker
do $$ begin
  perform tst.eq((select count(*) from public.cp_claim_emails(100)), (select count(*) from public.email_outbox where status = 'queued'), 'email worker claims every due email');
  perform tst.eq((select count(*) from public.cp_claim_emails(100)), 0, 'claimed emails are leased, not handed out twice');
end $$;

-- Access
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"90000000-0000-0000-0000-000000000002","aal":"aal2"}', true);
select tst.expect_error($$select public.cp_run_billing(now())$$, '42501', 'platform users cannot run billing directly');
select tst.expect_error($$select public.cp_mark_invoice_paid(gen_random_uuid(), 'upi', 'x', null)$$, '42501', 'platform users cannot mark invoices paid via the API');
do $$ declare n int; begin
  update public.platform_settings set tax_bps = 0;
  get diagnostics n = row_count;
  perform tst.eq(n, 0, 'support staff cannot change billing settings');
  perform tst.eq((select count(*) from public.platform_invoices) > 0, true, 'support staff can read invoices');
end $$;
rollback;
begin;
set local role anon;
select tst.expect_error($$select count(*) from public.platform_invoices$$, '42501', 'anon cannot read invoices');
select tst.expect_error($$select count(*) from public.email_outbox$$, '42501', 'anon cannot read the email outbox');
rollback;


-- =============================================================================
-- Phase 10: MFA, secret rotation, support access
-- =============================================================================
\echo '--- phase 10: platform security'
do $$ begin
  perform tst.eq((select bool_and(mfa_required) from public.platform_users), true, 'MFA is required for every platform account');
end $$;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"90000000-0000-0000-0000-000000000001","aal":"aal1"}', true);
do $$ begin
  perform tst.eq((cp.platform_role() is null)::text, 'true', 'no platform role before MFA (aal1)');
  perform tst.eq((select count(*) from public.tenants), 0, 'an aal1 session sees no businesses');
  perform tst.eq((select count(*) from public.platform_invoices), 0, 'an aal1 session sees no invoices');
  perform tst.eq((select count(*) from public.platform_users), 1, 'an aal1 session can still read its own staff row');
end $$;
rollback;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"90000000-0000-0000-0000-000000000001"}', true);
do $$ begin
  perform tst.eq((cp.platform_role() is null)::text, 'true', 'a session without an aal claim counts as aal1');
end $$;
rollback;
update public.platform_users set mfa_required = false where id = '90000000-0000-0000-0000-000000000002';
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"90000000-0000-0000-0000-000000000002","aal":"aal1"}', true);
do $$ begin
  perform tst.eq(cp.platform_role()::text, 'support', 'an account with MFA switched off keeps its role at aal1');
end $$;
rollback;
update public.platform_users set mfa_required = true where id = '90000000-0000-0000-0000-000000000002';

-- Secrets
select public.cp_put_secret('platform', null, 'rotation.test', 'old-ciphertext', 1);
do $$ declare v_id uuid; begin
  perform tst.eq((select count(*) from public.cp_stale_secrets(2)), (select count(*) from private.secrets where key_version <> 2), 'stale secrets are listed by key version');
  select id into v_id from private.secrets where name = 'rotation.test';
  perform tst.eq((select key_version from public.cp_get_secret_v2(v_id)), 1, 'ciphertext comes back with its key version');
  perform tst.eq(public.cp_rewrap_secret(v_id, 2, 'x', 3), false, 'rewrap refuses when the version changed underneath');
  perform tst.eq(public.cp_rewrap_secret(v_id, 1, 'new-ciphertext', 2), true, 'rewrap swaps the ciphertext and version');
  perform tst.eq((select ciphertext from private.secrets where id = v_id), 'new-ciphertext', 'rewrapped ciphertext stored');
end $$;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"90000000-0000-0000-0000-000000000001","aal":"aal2"}', true);
select tst.expect_error($$select * from public.cp_stale_secrets(1)$$, '42501', 'platform users cannot list secrets');
select tst.expect_error($$select public.cp_rewrap_secret(gen_random_uuid(), 1, 'x', 2)$$, '42501', 'platform users cannot rewrap secrets');
rollback;

-- Support access
select tst.expect_hint($$select public.cp_request_support_access('7e000000-0000-0000-0000-000000000001', '90000000-0000-0000-0000-000000000002', 'short', 2)$$,
  'reason_required', 'support access needs a real reason');
select tst.expect_hint($$select public.cp_request_support_access('7e000000-0000-0000-0000-000000000001', '90000000-0000-0000-0000-000000000002', 'Menu photos not loading for the owner', 48)$$,
  'bad_hours', 'support access is at most 24 hours');
do $$ declare g uuid; begin
  g := public.cp_request_support_access('7e000000-0000-0000-0000-000000000001', '90000000-0000-0000-0000-000000000002', 'Menu photos not loading for the owner', 2);
  perform set_config('tst.grant', g::text, false);
  perform tst.eq((select count(*) from public.cp_active_support_grant('7e000000-0000-0000-0000-000000000001', '90000000-0000-0000-0000-000000000002')), 0,
                 'a request gives no access until the owner approves');
end $$;
select tst.expect_hint($$select public.cp_request_support_access('7e000000-0000-0000-0000-000000000001', '90000000-0000-0000-0000-000000000002', 'Another reason for access', 1)$$,
  'already_open', 'one open request at a time');
select tst.expect_hint($$select public.cp_decide_support_access(current_setting('tst.grant')::uuid, '7e000000-0000-0000-0000-000000000002', true, 'Owner B')$$,
  'not_open', 'another business cannot approve the request');
select public.cp_decide_support_access(current_setting('tst.grant')::uuid, '7e000000-0000-0000-0000-000000000001', true, 'Owner A');
do $$ begin
  perform tst.eq((select count(*) from public.cp_active_support_grant('7e000000-0000-0000-0000-000000000001', '90000000-0000-0000-0000-000000000002')), 1,
                 'approved access is live');
  perform tst.eq((select count(*) from public.cp_active_support_grant('7e000000-0000-0000-0000-000000000001', '90000000-0000-0000-0000-000000000001')), 0,
                 'access is only for the staff member who asked');
  perform tst.eq((select round(extract(epoch from expires_at - starts_at) / 3600) from public.support_access_grants where id = current_setting('tst.grant')::uuid), 2,
                 'access runs for the requested hours from approval');
end $$;
select tst.expect_hint($$select public.cp_decide_support_access(current_setting('tst.grant')::uuid, '7e000000-0000-0000-0000-000000000001', false, 'Owner A')$$,
  'not_open', 'a decision cannot be changed afterwards');
update public.support_access_grants set starts_at = now() - interval '3 hours', expires_at = now() - interval '1 hour' where id = current_setting('tst.grant')::uuid;
do $$ begin
  perform tst.eq((select count(*) from public.cp_active_support_grant('7e000000-0000-0000-0000-000000000001', '90000000-0000-0000-0000-000000000002')), 0,
                 'expired access gives nothing');
  perform set_config('tst.grant2', public.cp_request_support_access('7e000000-0000-0000-0000-000000000001', '90000000-0000-0000-0000-000000000002', 'Follow-up on the photo issue', 1)::text, false);
  perform tst.eq((select status from public.support_access_grants where id = current_setting('tst.grant')::uuid), 'expired', 'an expired grant is closed when asking again');
end $$;
select public.cp_decide_support_access(current_setting('tst.grant2')::uuid, '7e000000-0000-0000-0000-000000000001', true, 'Owner A');
select public.cp_revoke_support_access(current_setting('tst.grant2')::uuid, '7e000000-0000-0000-0000-000000000001', 'Owner A');
do $$ begin
  perform tst.eq((select count(*) from public.cp_active_support_grant('7e000000-0000-0000-0000-000000000001', '90000000-0000-0000-0000-000000000002')), 0,
                 'revoked access gives nothing');
end $$;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"90000000-0000-0000-0000-000000000002","aal":"aal2"}', true);
select tst.expect_error($$select public.cp_request_support_access('7e000000-0000-0000-0000-000000000001', auth.uid(), 'Self-approved access please', 24)$$,
  '42501', 'support staff cannot create grants through the API');
select tst.expect_error($$select public.cp_decide_support_access(current_setting('tst.grant2')::uuid, '7e000000-0000-0000-0000-000000000001', true, 'me')$$,
  '42501', 'support staff cannot approve their own access');
do $$ declare n int; begin
  update public.support_access_grants set status = 'approved', approved_by_tenant = true;
  get diagnostics n = row_count;
  perform tst.eq(n, 0, 'support staff cannot edit grants directly');
end $$;
rollback;

\echo 'control plane suite: OK'
