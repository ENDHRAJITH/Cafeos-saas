-- =============================================================================
-- 0009 Database-level audit trail for sensitive configuration and money tables.
-- Captured in the same transaction as the change, attributed to auth.uid() (or
-- the actor set by the server), so it cannot be skipped by application code.
-- =============================================================================

create or replace function app.audit_row_change() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_old jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  v_new jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
  v_row jsonb := coalesce(v_new, v_old);
  v_tenant uuid := (v_row->>'tenant_id')::uuid;
  v_id text := coalesce(v_row->>'id', v_row->>'branch_id', v_row->>'tenant_id');
begin
  if tg_op = 'UPDATE' then
    -- ignore no-op updates and pure timestamp touches
    if (v_old - 'updated_at') = (v_new - 'updated_at') then return null; end if;
  end if;
  -- never copy credential-like columns into the audit trail
  v_old := v_old - 'pos_pin_hash' - 'provider_payload';
  v_new := v_new - 'pos_pin_hash' - 'provider_payload';
  insert into public.audit_logs (tenant_id, branch_id, actor_id, actor_type, action, entity_type, entity_id, before_data, after_data)
  values (v_tenant, nullif(v_row->>'branch_id', '')::uuid, app.actor_id(), app.actor_type(),
          tg_table_name || '.' || lower(tg_op), tg_table_name, v_id, v_old, v_new);
  return null;
end $$;

do $$
declare t text;
begin
  foreach t in array array[
    'business_profile', 'branches', 'branch_settings', 'tax_settings', 'roles', 'staff_profiles',
    'products', 'product_variants', 'coupons', 'loyalty_settings', 'expenses', 'payments', 'refunds',
    'purchase_orders', 'stock_adjustments', 'notification_preferences']
  loop
    execute format('create trigger %I after insert or update or delete on public.%I
                    for each row execute function app.audit_row_change()', t || '_audit', t);
  end loop;
end $$;

-- role_permissions has a composite key; audit it explicitly.
create or replace function app.audit_role_permissions() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare r record := coalesce(new, old);
begin
  insert into public.audit_logs (tenant_id, actor_id, actor_type, action, entity_type, entity_id, after_data)
  values (r.tenant_id, app.actor_id(), app.actor_type(), 'role_permissions.' || lower(tg_op), 'role', r.role_id::text,
          jsonb_build_object('permission', r.permission_key));
  return null;
end $$;
create trigger role_permissions_audit after insert or delete on public.role_permissions
  for each row execute function app.audit_role_permissions();
