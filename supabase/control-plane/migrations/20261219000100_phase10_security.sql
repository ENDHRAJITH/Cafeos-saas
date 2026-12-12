-- =============================================================================
-- Phase 10: platform security
--   * MFA for platform staff, enforced here in the database: a staff member
--     whose account requires MFA has no platform role (so RLS shows nothing)
--     until their session is at assurance level aal2 (TOTP verified).
--   * Secret key rotation: read ciphertext with its key version; list secrets
--     still on an old key.
--   * Support access: a request (reason, 1-24 h) that the business owner
--     approves or declines; access counts only while approved and unexpired.
-- =============================================================================

-- Session assurance level from the request JWT (Supabase puts it in the "aal" claim).
create or replace function cp.session_aal() returns text
language sql stable set search_path = pg_temp as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'aal', 'aal1')
$$;

create or replace function cp.platform_role() returns public.platform_role
language sql stable security definer set search_path = public, pg_temp as $$
  select role from public.platform_users
   where id = auth.uid() and is_active and (not mfa_required or cp.session_aal() = 'aal2')
$$;

-- MFA is on by default for every platform account (existing ones included).
alter table public.platform_users alter column mfa_required set default true;
update public.platform_users set mfa_required = true where not mfa_required;

-- Staff can always read their own row (needed before MFA is completed).
drop policy if exists platform_users_self_read on public.platform_users;
create policy platform_users_self_read on public.platform_users for select to authenticated using (id = auth.uid());

grant execute on function cp.session_aal() to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Secrets: key versions
-- -----------------------------------------------------------------------------
create or replace function public.cp_get_secret_v2(p_id uuid)
returns table (ciphertext text, key_version integer)
language sql stable security definer set search_path = private, public, pg_temp as $$
  select s.ciphertext, s.key_version from private.secrets s where s.id = p_id
$$;

create or replace function public.cp_stale_secrets(p_current_version integer, p_limit integer default 100)
returns table (id uuid, owner_type text, owner_id uuid, name text, ciphertext text, key_version integer)
language sql stable security definer set search_path = private, public, pg_temp as $$
  select s.id, s.owner_type, s.owner_id, s.name, s.ciphertext, s.key_version
    from private.secrets s where s.key_version <> p_current_version
   order by s.created_at limit least(greatest(p_limit, 1), 500)
$$;

-- Replace one secret's ciphertext only if it is still on the version that was read (no lost updates).
create or replace function public.cp_rewrap_secret(p_id uuid, p_old_version integer, p_ciphertext text, p_new_version integer)
returns boolean
language plpgsql security definer set search_path = private, public, pg_temp as $$
begin
  update private.secrets set ciphertext = p_ciphertext, key_version = p_new_version, rotated_at = now()
   where id = p_id and key_version = p_old_version;
  return found;
end $$;

revoke all on function public.cp_get_secret_v2(uuid) from public, anon, authenticated;
revoke all on function public.cp_stale_secrets(integer, integer) from public, anon, authenticated;
revoke all on function public.cp_rewrap_secret(uuid, integer, text, integer) from public, anon, authenticated;
grant execute on function public.cp_get_secret_v2(uuid) to service_role;
grant execute on function public.cp_stale_secrets(integer, integer) to service_role;
grant execute on function public.cp_rewrap_secret(uuid, integer, text, integer) to service_role;

-- -----------------------------------------------------------------------------
-- Support access
-- -----------------------------------------------------------------------------
alter table public.support_access_grants
  add column if not exists hours integer not null default 2 check (hours between 1 and 24),
  add column if not exists status text not null default 'requested'
    check (status in ('requested', 'approved', 'declined', 'revoked', 'expired')),
  add column if not exists decided_at timestamptz,
  add column if not exists decided_by text;

-- One open request or live grant per staff member and business.
create unique index if not exists support_access_one_open on public.support_access_grants (tenant_id, platform_user_id)
  where status in ('requested', 'approved') and revoked_at is null;

-- Request (support staff). Owner consent is required before it counts.
create or replace function public.cp_request_support_access(p_tenant uuid, p_user uuid, p_reason text, p_hours integer)
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  if length(coalesce(trim(p_reason), '')) < 10 then
    raise exception 'Give a reason of at least 10 characters' using errcode = 'check_violation', hint = 'reason_required';
  end if;
  if p_hours is null or p_hours not between 1 and 24 then
    raise exception 'Access can last 1 to 24 hours' using errcode = 'check_violation', hint = 'bad_hours';
  end if;
  -- Close anything stale first so the unique index only sees live rows.
  update public.support_access_grants set status = 'expired'
   where tenant_id = p_tenant and platform_user_id = p_user and status = 'approved' and expires_at <= now();
  update public.support_access_grants set status = 'expired'
   where tenant_id = p_tenant and platform_user_id = p_user and status = 'requested' and created_at < now() - interval '7 days';
  if exists (select 1 from public.support_access_grants
              where tenant_id = p_tenant and platform_user_id = p_user and status in ('requested', 'approved') and revoked_at is null) then
    raise exception 'There is already an open request or active access' using errcode = 'unique_violation', hint = 'already_open';
  end if;
  insert into public.support_access_grants (tenant_id, platform_user_id, reason, scopes, hours, starts_at, expires_at, created_by)
  values (p_tenant, p_user, trim(p_reason), '{read}', p_hours, now(), now() + make_interval(hours => p_hours), p_user)
  returning id into v_id;
  return v_id;
end $$;

-- Owner decision (called by the server after it has checked the caller is the business owner).
create or replace function public.cp_decide_support_access(p_grant uuid, p_tenant uuid, p_approve boolean, p_decided_by text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare g public.support_access_grants;
begin
  select * into g from public.support_access_grants where id = p_grant and tenant_id = p_tenant for update;
  if not found or g.status <> 'requested' then
    raise exception 'This request is no longer open' using errcode = 'check_violation', hint = 'not_open';
  end if;
  if p_approve then
    update public.support_access_grants
       set status = 'approved', approved_by_tenant = true, decided_at = now(), decided_by = left(p_decided_by, 120),
           starts_at = now(), expires_at = now() + make_interval(hours => g.hours)
     where id = p_grant;
  else
    update public.support_access_grants
       set status = 'declined', decided_at = now(), decided_by = left(p_decided_by, 120)
     where id = p_grant;
  end if;
end $$;

-- Revoke (owner or platform).
create or replace function public.cp_revoke_support_access(p_grant uuid, p_tenant uuid, p_by text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.support_access_grants
     set status = 'revoked', revoked_at = now(), decided_by = coalesce(decided_by, left(p_by, 120))
   where id = p_grant and tenant_id = p_tenant and status in ('requested', 'approved');
  if not found then
    raise exception 'Nothing to revoke' using errcode = 'check_violation', hint = 'not_open';
  end if;
end $$;

-- The live grant for this staff member and business, or nothing.
create or replace function public.cp_active_support_grant(p_tenant uuid, p_user uuid)
returns table (id uuid, reason text, expires_at timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select g.id, g.reason, g.expires_at from public.support_access_grants g
   where g.tenant_id = p_tenant and g.platform_user_id = p_user and g.status = 'approved'
     and g.approved_by_tenant and g.revoked_at is null and now() between g.starts_at and g.expires_at
$$;

revoke all on function public.cp_request_support_access(uuid, uuid, text, integer) from public, anon, authenticated;
revoke all on function public.cp_decide_support_access(uuid, uuid, boolean, text) from public, anon, authenticated;
revoke all on function public.cp_revoke_support_access(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.cp_active_support_grant(uuid, uuid) from public, anon, authenticated;
grant execute on function public.cp_request_support_access(uuid, uuid, text, integer) to service_role;
grant execute on function public.cp_decide_support_access(uuid, uuid, boolean, text) to service_role;
grant execute on function public.cp_revoke_support_access(uuid, uuid, text) to service_role;
grant execute on function public.cp_active_support_grant(uuid, uuid) to service_role;
