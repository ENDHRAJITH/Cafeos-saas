-- =============================================================================
-- Phase 10: AI assistant
--   * Permission assistant.use (admins and managers by default), behind the
--     ai_assistant plan feature.
--   * Off until the business switches it on (business_profile.assistant_enabled),
--     because questions and the business data the assistant reads are sent to
--     the AI provider.
--   * Every question is logged (assistant_usage) and rate limited here, in the
--     database, so the limit holds in shared and dedicated deployments alike.
-- The assistant reads data only through the asking staff member's own session
-- (RLS + app.has_permission); nothing here widens what they can see.
-- =============================================================================

insert into public.permissions (key, module, description, is_sensitive)
values ('assistant.use', 'assistant', 'Ask the AI assistant about the business', true)
on conflict (key) do nothing;

insert into app.default_role_permissions (role_key, permission_key)
values ('admin', 'assistant.use'), ('manager', 'assistant.use')
on conflict do nothing;

insert into public.role_permissions (tenant_id, role_id, permission_key)
select r.tenant_id, r.id, 'assistant.use'
  from public.roles r
 where r.is_system and r.key in ('admin', 'manager')
on conflict do nothing;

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
    when p_permission = 'assistant.use' then 'ai_assistant'
    else null
  end
$$;

alter table public.business_profile
  add column if not exists assistant_enabled boolean not null default false;

-- -----------------------------------------------------------------------------
-- Usage log
-- -----------------------------------------------------------------------------
create table if not exists public.assistant_usage (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id) on delete cascade,
  user_id            uuid not null,
  created_at         timestamptz not null default now(),
  finished_at        timestamptz,
  outcome            text not null default 'pending'
                     check (outcome in ('pending', 'ok', 'refused', 'error', 'incomplete')),
  model              text,
  input_tokens       integer not null default 0 check (input_tokens >= 0),
  output_tokens      integer not null default 0 check (output_tokens >= 0),
  cache_read_tokens  integer not null default 0 check (cache_read_tokens >= 0),
  tool_calls         integer not null default 0 check (tool_calls >= 0)
);
create index if not exists assistant_usage_tenant_time_idx on public.assistant_usage (tenant_id, created_at desc);
create index if not exists assistant_usage_user_time_idx on public.assistant_usage (tenant_id, user_id, created_at desc);

alter table public.assistant_usage enable row level security;
alter table public.assistant_usage force row level security;
revoke all on public.assistant_usage from anon, authenticated;
grant select on public.assistant_usage to authenticated;
-- Staff see their own questions; settings managers see the business's usage.
drop policy if exists assistant_usage_read on public.assistant_usage;
create policy assistant_usage_read on public.assistant_usage for select to authenticated
  using (app.is_tenant_member(tenant_id)
         and (user_id = auth.uid() or app.has_permission(tenant_id, 'settings.manage')));

-- Limits (per staff member per hour, per business per day).
create or replace function app.assistant_limits() returns jsonb
language sql immutable set search_path = pg_temp as $$
  select '{"per_user_hour": 20, "per_tenant_day": 200}'::jsonb
$$;

-- Starts a question: checks permission, the business switch and the limits,
-- then records it. Returns the usage id that assistant_finish closes.
create or replace function public.assistant_begin(p_tenant uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id     uuid;
  v_limits jsonb := app.assistant_limits();
begin
  perform app.require(app.has_permission(p_tenant, 'assistant.use'), 'You cannot use the assistant', 'forbidden');
  perform app.require(coalesce((select assistant_enabled from public.business_profile where tenant_id = p_tenant), false),
                      'The assistant is switched off for this business', 'assistant_off');

  -- Serialise per user so parallel requests can't slip past the limit.
  perform pg_advisory_xact_lock(hashtextextended(p_tenant::text || ':assistant:' || auth.uid()::text, 0));
  if (select count(*) from public.assistant_usage
       where tenant_id = p_tenant and user_id = auth.uid() and created_at > now() - interval '1 hour')
     >= (v_limits ->> 'per_user_hour')::integer then
    perform app.require(false, 'You have asked a lot of questions in the last hour. Try again later.', 'assistant_limit');
  end if;
  if (select count(*) from public.assistant_usage
       where tenant_id = p_tenant and created_at > now() - interval '1 day')
     >= (v_limits ->> 'per_tenant_day')::integer then
    perform app.require(false, 'The assistant has reached today''s limit for this business.', 'assistant_limit');
  end if;

  insert into public.assistant_usage (tenant_id, user_id) values (p_tenant, auth.uid()) returning id into v_id;
  return v_id;
end $$;

create or replace function public.assistant_finish(
  p_usage uuid, p_outcome text, p_model text, p_input integer, p_output integer, p_cache_read integer, p_tool_calls integer
) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_outcome not in ('ok', 'refused', 'error', 'incomplete') then
    perform app.bad_input('Unknown outcome', 'bad_outcome');
  end if;
  update public.assistant_usage
     set outcome = p_outcome, model = left(p_model, 80), finished_at = now(),
         input_tokens = greatest(coalesce(p_input, 0), 0), output_tokens = greatest(coalesce(p_output, 0), 0),
         cache_read_tokens = greatest(coalesce(p_cache_read, 0), 0), tool_calls = greatest(coalesce(p_tool_calls, 0), 0)
   where id = p_usage and user_id = auth.uid() and outcome = 'pending';
end $$;

-- Switch the assistant on or off (audited).
create or replace function public.set_assistant_enabled(p_tenant uuid, p_enabled boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform app.require(app.has_permission(p_tenant, 'settings.manage'), 'You cannot change business settings', 'forbidden');
  perform app.require(coalesce((select 'ai_assistant' = any (features) from public.tenants where id = p_tenant), false),
                      'The AI assistant is not included in your plan', 'not_in_plan');
  update public.business_profile set assistant_enabled = p_enabled where tenant_id = p_tenant;
  perform app.write_audit(p_tenant, case when p_enabled then 'assistant.enabled' else 'assistant.disabled' end,
                          'business_profile', p_tenant::text);
end $$;

revoke all on function public.assistant_begin(uuid) from public, anon;
revoke all on function public.assistant_finish(uuid, text, text, integer, integer, integer, integer) from public, anon;
revoke all on function public.set_assistant_enabled(uuid, boolean) from public, anon;
grant execute on function public.assistant_begin(uuid) to authenticated;
grant execute on function public.assistant_finish(uuid, text, text, integer, integer, integer, integer) to authenticated;
grant execute on function public.set_assistant_enabled(uuid, boolean) to authenticated;

-- -----------------------------------------------------------------------------
-- Secret key rotation: integration secrets still on an old key, and a
-- compare-and-swap rewrap (service role only; the app holds the keys).
-- -----------------------------------------------------------------------------
create or replace function public.stale_integration_secrets(p_current_version integer, p_limit integer default 100)
returns table (tenant_id uuid, name text, ciphertext text, key_version integer)
language sql stable security definer set search_path = private, public, pg_temp as $$
  select s.tenant_id, s.name, s.ciphertext, s.key_version from private.integration_secrets s
   where s.key_version <> p_current_version order by s.tenant_id, s.name limit least(greatest(p_limit, 1), 500)
$$;

create or replace function public.rewrap_integration_secret(p_tenant uuid, p_name text, p_old_version integer, p_ciphertext text, p_new_version integer)
returns boolean
language plpgsql security definer set search_path = private, public, pg_temp as $$
begin
  update private.integration_secrets set ciphertext = p_ciphertext, key_version = p_new_version, updated_at = now()
   where tenant_id = p_tenant and name = p_name and key_version = p_old_version;
  return found;
end $$;

revoke all on function public.stale_integration_secrets(integer, integer) from public, anon, authenticated;
revoke all on function public.rewrap_integration_secret(uuid, text, integer, text, integer) from public, anon, authenticated;
grant execute on function public.stale_integration_secrets(integer, integer) to service_role;
grant execute on function public.rewrap_integration_secret(uuid, text, integer, text, integer) to service_role;

-- -----------------------------------------------------------------------------
-- Support access: the owner's decisions are recorded in the business's own
-- audit log (the grant itself lives in the control plane).
-- -----------------------------------------------------------------------------
create or replace function public.record_support_decision(p_tenant uuid, p_grant uuid, p_decision text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform app.require(app.is_owner(p_tenant), 'Only the business owner can decide on support access', 'forbidden');
  if p_decision not in ('approved', 'declined', 'revoked') then
    perform app.bad_input('Unknown decision', 'bad_decision');
  end if;
  perform app.write_audit(p_tenant, 'support.access_' || p_decision, 'support_access', p_grant::text, null,
                          jsonb_build_object('decision', p_decision), null);
end $$;
revoke all on function public.record_support_decision(uuid, uuid, text) from public, anon;
grant execute on function public.record_support_decision(uuid, uuid, text) to authenticated;
