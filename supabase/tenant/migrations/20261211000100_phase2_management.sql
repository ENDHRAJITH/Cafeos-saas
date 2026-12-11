-- =============================================================================
-- 0010 Phase 2: management guards
--
--   * Plan limits (branches, staff, products, tables) enforced in the database.
--   * Staff escalation guards: a staff manager can only assign roles whose
--     permissions they hold themselves, and only branches they can access.
--   * POS PIN hashes are not readable or writable through table grants; they
--     are set via RPCs and exposed only as has_pos_pin.
--   * Invite acceptance, staff email snapshot.
--   * Atomic RPCs (SECURITY INVOKER, so RLS still applies) for replacing
--     business hours and rotating a table's QR code.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Plan limits
--   tenants.limits = {"branches": 3, "staff": 15, "products": null, ...}
--   missing key or null = unlimited. Only staff-initiated writes are limited
--   (auth.uid() set); provisioning and platform operations run as service role.
-- -----------------------------------------------------------------------------
create or replace function app.tenant_limit(p_tenant uuid, p_key text) returns integer
language sql stable security definer set search_path = public, pg_temp as $$
  select case when jsonb_typeof(t.limits -> p_key) = 'number' then (t.limits ->> p_key)::integer end
    from public.tenants t where t.id = p_tenant
$$;

create or replace function app.enforce_plan_limit() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_key   text := tg_argv[0];
  v_limit integer;
  v_count integer;
begin
  if auth.uid() is null then
    return new;
  end if;
  -- Only rows that start counting need a check.
  if tg_op = 'UPDATE' then
    if v_key = 'staff' and not (new.status in ('invited', 'active') and old.status not in ('invited', 'active')) then
      return new;
    elsif v_key in ('branches', 'products') and not (old.deleted_at is not null and new.deleted_at is null) then
      return new;
    elsif v_key = 'tables' and not (new.is_active and not old.is_active) then
      return new;
    end if;
  end if;

  v_limit := app.tenant_limit(new.tenant_id, v_key);
  if v_limit is null then
    return new;
  end if;

  -- Serialize concurrent inserts for this tenant + limit.
  perform pg_advisory_xact_lock(hashtextextended(new.tenant_id::text || ':' || v_key, 0));

  v_count := case v_key
    when 'branches' then (select count(*) from public.branches where tenant_id = new.tenant_id and deleted_at is null)
    when 'products' then (select count(*) from public.products where tenant_id = new.tenant_id and deleted_at is null)
    when 'tables'   then (select count(*) from public.restaurant_tables where tenant_id = new.tenant_id and is_active)
    when 'staff'    then (select count(*) from public.staff_profiles where tenant_id = new.tenant_id and status in ('invited', 'active'))
  end;
  if v_count >= v_limit then
    raise exception 'plan_limit:% (limit %)', v_key, v_limit using errcode = 'PL001';
  end if;
  return new;
end $$;

create trigger branches_plan_limit before insert or update of deleted_at on public.branches
  for each row execute function app.enforce_plan_limit('branches');
create trigger products_plan_limit before insert or update of deleted_at on public.products
  for each row execute function app.enforce_plan_limit('products');
create trigger restaurant_tables_plan_limit before insert or update of is_active on public.restaurant_tables
  for each row execute function app.enforce_plan_limit('tables');
create trigger staff_profiles_plan_limit before insert or update of status on public.staff_profiles
  for each row execute function app.enforce_plan_limit('staff');

-- -----------------------------------------------------------------------------
-- Escalation guards for staff management
-- -----------------------------------------------------------------------------
-- True when the caller may give someone p_role: owners may assign any role;
-- everyone else only non-owner roles whose permissions are a subset of their own.
create or replace function app.can_assign_role(p_tenant uuid, p_role uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.is_owner(p_tenant) or (
    not app.role_is_owner(p_role)
    and exists (select 1 from public.roles r where r.id = p_role and r.tenant_id = p_tenant)
    and not exists (
      select rp.permission_key from public.role_permissions rp where rp.role_id = p_role
      except
      select mine.permission_key
        from public.staff_profiles s
        join public.role_permissions mine on mine.role_id = s.role_id
       where s.tenant_id = p_tenant and s.user_id = auth.uid() and s.status = 'active'
    )
  )
$$;

-- True when the caller may give someone access to p_branches (null = all branches).
create or replace function app.can_assign_branches(p_tenant uuid, p_branches uuid[]) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.staff_profiles s
     where s.tenant_id = p_tenant and s.user_id = auth.uid() and s.status = 'active'
       and (s.branch_ids is null or (p_branches is not null and p_branches <@ s.branch_ids))
  )
$$;

drop policy staff_profiles_insert on public.staff_profiles;
drop policy staff_profiles_update on public.staff_profiles;

create policy staff_profiles_insert on public.staff_profiles for insert to authenticated
  with check (app.can_write(tenant_id, 'staff.manage')
              and user_id <> auth.uid()
              and app.can_assign_role(tenant_id, role_id)
              and app.can_assign_branches(tenant_id, branch_ids));
-- USING: the row as it is now must be within the caller's authority (a manager
-- cannot suspend an admin). WITH CHECK: the row as it will be, likewise.
create policy staff_profiles_update on public.staff_profiles for update to authenticated
  using (app.can_write(tenant_id, 'staff.manage')
         and user_id <> auth.uid()
         and app.can_assign_role(tenant_id, role_id)
         and app.can_assign_branches(tenant_id, branch_ids))
  with check (app.can_write(tenant_id, 'staff.manage')
              and user_id <> auth.uid()
              and app.can_assign_role(tenant_id, role_id)
              and app.can_assign_branches(tenant_id, branch_ids));

-- Custom roles are a plan feature; permission sets remain owner-only (0007).
drop policy roles_write on public.roles;
create policy roles_insert on public.roles for insert to authenticated
  with check (app.can_write(tenant_id, 'staff.manage') and app.has_feature(tenant_id, 'advanced_permissions')
              and not is_owner and not is_system);
create policy roles_update on public.roles for update to authenticated
  using (app.can_write(tenant_id, 'staff.manage') and not is_owner and not is_system)
  with check (app.can_write(tenant_id, 'staff.manage') and not is_owner and not is_system);
create policy roles_delete on public.roles for delete to authenticated
  using (app.can_write(tenant_id, 'staff.manage') and not is_owner and not is_system);

-- -----------------------------------------------------------------------------
-- Staff email snapshot (auth.users is not readable by tenant staff)
-- -----------------------------------------------------------------------------
alter table public.staff_profiles add column email text;
update public.staff_profiles s set email = u.email from auth.users u where u.id = s.user_id and s.email is null;

create or replace function app.staff_profiles_fill_email() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'INSERT' or new.user_id is distinct from old.user_id then
    new.email := (select u.email from auth.users u where u.id = new.user_id);
  else
    new.email := old.email;   -- not editable by staff managers
  end if;
  return new;
end $$;
create trigger staff_profiles_email before insert or update on public.staff_profiles
  for each row execute function app.staff_profiles_fill_email();

-- -----------------------------------------------------------------------------
-- POS PIN: hash never leaves the database through table access
-- -----------------------------------------------------------------------------
alter table public.staff_profiles
  add column has_pos_pin boolean generated always as (pos_pin_hash is not null) stored,
  add constraint staff_profiles_pin_hash_format check (pos_pin_hash is null or pos_pin_hash ~ '^scrypt\$[0-9]+\$[0-9]+\$[0-9]+\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$');

revoke select, insert, update on public.staff_profiles from authenticated;
grant select (id, tenant_id, user_id, role_id, branch_ids, employee_code, display_name, status,
              hourly_rate_minor, joined_at, created_at, updated_at, email, has_pos_pin)
  on public.staff_profiles to authenticated;
grant insert (tenant_id, user_id, role_id, branch_ids, employee_code, display_name, status, hourly_rate_minor, joined_at)
  on public.staff_profiles to authenticated;
grant update (role_id, branch_ids, employee_code, display_name, status, hourly_rate_minor, joined_at)
  on public.staff_profiles to authenticated;

-- Set or clear another staff member's PIN (same authority as editing them).
create or replace function public.set_staff_pos_pin(p_staff_id uuid, p_pin_hash text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.staff_profiles;
begin
  select * into v from public.staff_profiles where id = p_staff_id;
  if v.id is null
     or v.user_id = auth.uid()
     or not app.can_write(v.tenant_id, 'staff.manage')
     or not app.can_assign_role(v.tenant_id, v.role_id)
     or not app.can_assign_branches(v.tenant_id, v.branch_ids) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  update public.staff_profiles set pos_pin_hash = p_pin_hash where id = p_staff_id;
end $$;

-- Any active staff member may set their own PIN.
create or replace function public.set_own_pos_pin(p_tenant_id uuid, p_pin_hash text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not app.is_tenant_member(p_tenant_id)
     or not exists (select 1 from public.tenants where id = p_tenant_id and status = 'active') then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  update public.staff_profiles set pos_pin_hash = p_pin_hash
   where tenant_id = p_tenant_id and user_id = auth.uid() and status = 'active';
end $$;

-- -----------------------------------------------------------------------------
-- Invitations
-- -----------------------------------------------------------------------------
-- Called after the invited user signs in (invite link or existing password).
create or replace function public.accept_staff_invite(p_tenant_id uuid) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_count integer;
begin
  if auth.uid() is null then
    return false;
  end if;
  update public.staff_profiles s
     set status = 'active', joined_at = coalesce(s.joined_at, current_date)
   where s.tenant_id = p_tenant_id and s.user_id = auth.uid() and s.status = 'invited'
     and exists (select 1 from public.tenants t where t.id = p_tenant_id and t.status = 'active');
  get diagnostics v_count = row_count;
  return v_count > 0;
end $$;

-- -----------------------------------------------------------------------------
-- Atomic helpers. SECURITY INVOKER: the caller's RLS policies apply.
-- -----------------------------------------------------------------------------
-- p_hours: [{"weekday":1,"opens_at":"08:00","closes_at":"22:00"}, {"weekday":0,"is_closed":true}]
create or replace function public.set_business_hours(p_branch_id uuid, p_hours jsonb) returns void
language plpgsql security invoker set search_path = public, pg_temp as $$
declare v_tenant uuid;
begin
  select tenant_id into v_tenant from public.branches where id = p_branch_id;
  if v_tenant is null or not app.can_write(v_tenant, 'settings.manage') then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  delete from public.business_hours where branch_id = p_branch_id;
  insert into public.business_hours (tenant_id, branch_id, weekday, opens_at, closes_at, is_closed)
  select v_tenant, p_branch_id, (h->>'weekday')::smallint,
         nullif(h->>'opens_at', '')::time, nullif(h->>'closes_at', '')::time,
         coalesce((h->>'is_closed')::boolean, false)
    from jsonb_array_elements(p_hours) h;
end $$;

-- Deactivates the table's current QR (if any) and issues a new one.
create or replace function public.rotate_table_qr(p_table_id uuid, p_token text) returns uuid
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_table public.restaurant_tables;
  v_old   uuid;
  v_new   uuid;
begin
  select * into v_table from public.restaurant_tables where id = p_table_id;
  if v_table.id is null then
    raise exception 'table not found' using errcode = 'no_data_found';
  end if;
  update public.qr_codes set is_active = false, deactivated_at = now()
   where table_id = p_table_id and is_active
  returning id into v_old;
  insert into public.qr_codes (tenant_id, branch_id, table_id, kind, token)
  values (v_table.tenant_id, v_table.branch_id, p_table_id, 'table', p_token)
  returning id into v_new;
  if v_old is not null then
    update public.qr_codes set replaced_by_id = v_new where id = v_old;
  end if;
  return v_new;
end $$;

revoke execute on function
  public.set_staff_pos_pin(uuid, text), public.set_own_pos_pin(uuid, text), public.accept_staff_invite(uuid),
  public.set_business_hours(uuid, jsonb), public.rotate_table_qr(uuid, text)
  from public, anon;
grant execute on function
  public.set_staff_pos_pin(uuid, text), public.set_own_pos_pin(uuid, text), public.accept_staff_invite(uuid),
  public.set_business_hours(uuid, jsonb), public.rotate_table_qr(uuid, text)
  to authenticated, service_role;
grant execute on function app.can_assign_role(uuid, uuid), app.can_assign_branches(uuid, uuid[]),
  app.tenant_limit(uuid, text) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Every branch has a settings row (creating a branch needs only branches.manage).
-- -----------------------------------------------------------------------------
create or replace function app.branches_create_settings() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.branch_settings (branch_id, tenant_id) values (new.id, new.tenant_id)
  on conflict (branch_id) do nothing;
  return new;
end $$;
create trigger branches_create_settings after insert on public.branches
  for each row execute function app.branches_create_settings();

-- -----------------------------------------------------------------------------
-- Pre-flight for invitations: lets the app refuse BEFORE creating an auth user
-- and sending an email. RLS re-checks the same rules on the actual insert.
-- Returns null when allowed, otherwise a reason code.
-- -----------------------------------------------------------------------------
create or replace function public.check_staff_assignment(p_tenant_id uuid, p_role_id uuid, p_branch_ids uuid[])
returns text
language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare v_limit integer;
begin
  if not app.can_write(p_tenant_id, 'staff.manage') then return 'forbidden'; end if;
  if not app.can_assign_role(p_tenant_id, p_role_id) then return 'role_not_assignable'; end if;
  if not app.can_assign_branches(p_tenant_id, p_branch_ids) then return 'branches_not_assignable'; end if;
  v_limit := app.tenant_limit(p_tenant_id, 'staff');
  if v_limit is not null and (select count(*) from public.staff_profiles
                               where tenant_id = p_tenant_id and status in ('invited', 'active')) >= v_limit then
    return 'plan_limit';
  end if;
  return null;
end $$;
revoke execute on function public.check_staff_assignment(uuid, uuid, uuid[]) from public, anon;
grant execute on function public.check_staff_assignment(uuid, uuid, uuid[]) to authenticated, service_role;
