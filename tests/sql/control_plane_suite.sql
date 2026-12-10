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
select set_config('request.jwt.claims', '{"sub":"90000000-0000-0000-0000-000000000003"}', true);
do $$ begin
  perform tst.eq((select count(*) from public.tenants), 0, 'non-platform user sees no tenants');
end $$;
select tst.expect_error($$select count(*) from private.secrets$$, '42501', 'secrets schema is not accessible to API roles');
rollback;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"90000000-0000-0000-0000-000000000002"}', true);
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
select set_config('request.jwt.claims', '{"sub":"90000000-0000-0000-0000-000000000001"}', true);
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
select set_config('request.jwt.claims', '{"sub":"90000000-0000-0000-0000-000000000001"}', true);
select tst.expect_error($$select public.cp_get_secret(gen_random_uuid())$$, '42501', 'even super admins cannot read secrets via the API');
rollback;

\echo 'control plane suite: OK'
