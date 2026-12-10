-- =============================================================================
-- 0008 Permission catalogue, system units, tenant bootstrap, storage buckets
-- =============================================================================

insert into public.permissions (key, module, description, is_sensitive) values
  ('dashboard.view',          'dashboard',  'View business dashboard',                 true),
  ('orders.view',             'orders',     'View orders and bills',                   true),
  ('orders.create',           'orders',     'Create orders (POS)',                     false),
  ('orders.update_status',    'orders',     'Complete orders',                         false),
  ('orders.cancel',           'orders',     'Cancel orders',                           false),
  ('pos.use',                 'pos',        'Use POS billing screen',                  false),
  ('discounts.apply',         'pos',        'Apply manual discounts',                  true),
  ('kitchen.view',            'kitchen',    'View kitchen display',                    false),
  ('kitchen.update',          'kitchen',    'Accept / prepare / mark ready',           false),
  ('payments.view',           'payments',   'View payments',                           true),
  ('payments.record_manual',  'payments',   'Record cash / manual payments',           true),
  ('payments.refund',         'payments',   'Issue refunds',                           true),
  ('menu.view',               'menu',       'View menu',                               false),
  ('menu.manage',             'menu',       'Edit menu, prices and availability',      false),
  ('tables.view',             'tables',     'View tables and QR codes',                false),
  ('tables.manage',           'tables',     'Manage tables, sessions and QR codes',    false),
  ('reservations.manage',     'tables',     'Manage reservations',                     false),
  ('customers.view',          'crm',        'View customers',                          true),
  ('customers.manage',        'crm',        'Edit customers and notes',                true),
  ('feedback.view',           'crm',        'View customer feedback',                  false),
  ('loyalty.manage',          'crm',        'Manage loyalty rules, coupons, adjustments', true),
  ('inventory.view',          'inventory',  'View stock levels',                       false),
  ('inventory.manage',        'inventory',  'Adjust stock, record wastage',            false),
  ('recipes.manage',          'inventory',  'Edit recipes',                            false),
  ('suppliers.view',          'purchasing', 'View suppliers',                          false),
  ('suppliers.manage',        'purchasing', 'Manage suppliers',                        false),
  ('purchases.view',          'purchasing', 'View purchase orders and invoices',       true),
  ('purchases.manage',        'purchasing', 'Create purchase orders, receive goods',   true),
  ('purchases.approve',       'purchasing', 'Approve purchase orders',                 true),
  ('expenses.view',           'finance',    'View expenses',                           true),
  ('expenses.manage',         'finance',    'Record expenses',                         true),
  ('reports.view',            'reports',    'View operational reports',                true),
  ('reports.financial',       'reports',    'View financial reports and profit',       true),
  ('staff.view',              'staff',      'View staff',                              false),
  ('staff.manage',            'staff',      'Invite and manage staff',                 true),
  ('branches.manage',         'settings',   'Manage branches',                         true),
  ('settings.manage',         'settings',   'Manage business settings',                true),
  ('integrations.manage',     'settings',   'Manage payment / WhatsApp integrations',  true),
  ('notifications.view',      'notifications', 'View notification logs',               false),
  ('notifications.manage',    'notifications', 'Manage templates and preferences',     true),
  ('audit.view',              'audit',      'View audit log',                          true)
on conflict (key) do update set description = excluded.description, module = excluded.module,
                                is_sensitive = excluded.is_sensitive;

insert into public.units (tenant_id, code, name, dimension, factor_to_base) values
  (null, 'g',   'Gram',        'mass',   1),
  (null, 'kg',  'Kilogram',    'mass',   1000),
  (null, 'mg',  'Milligram',   'mass',   0.001),
  (null, 'ml',  'Millilitre',  'volume', 1),
  (null, 'l',   'Litre',       'volume', 1000),
  (null, 'pc',  'Piece',       'count',  1),
  (null, 'dz',  'Dozen',       'count',  12),
  (null, 'slice','Slice',      'count',  1)
on conflict do nothing;

-- -----------------------------------------------------------------------------
-- Default role → permission matrix (tenants can create custom roles later).
-- -----------------------------------------------------------------------------
create table app.default_role_permissions (
  role_key        text not null,
  permission_key  text not null references public.permissions(key),
  primary key (role_key, permission_key)
);

insert into app.default_role_permissions (role_key, permission_key)
select 'admin', key from public.permissions
union all
select 'manager', unnest(array['dashboard.view','orders.view','orders.create','orders.update_status','orders.cancel',
  'pos.use','discounts.apply','kitchen.view','kitchen.update','payments.view','payments.record_manual',
  'menu.view','menu.manage','tables.view','tables.manage','reservations.manage','customers.view','customers.manage',
  'feedback.view','inventory.view','inventory.manage','suppliers.view','purchases.view','purchases.manage',
  'staff.view','reports.view','expenses.view','notifications.view'])
union all
select 'cashier', unnest(array['orders.view','orders.create','orders.update_status','pos.use','discounts.apply',
  'kitchen.view','payments.view','payments.record_manual','menu.view','tables.view','tables.manage',
  'reservations.manage','customers.view'])
union all
select 'kitchen', unnest(array['kitchen.view','kitchen.update','menu.view'])
union all
select 'inventory_manager', unnest(array['inventory.view','inventory.manage','recipes.manage','suppliers.view',
  'suppliers.manage','purchases.view','purchases.manage','menu.view'])
union all
select 'delivery', unnest(array['kitchen.view','orders.view','tables.view'])
on conflict do nothing;

-- -----------------------------------------------------------------------------
-- Tenant bootstrap — called by the provisioning worker (service role only).
-- Idempotent: safe to retry after a partial failure.
-- -----------------------------------------------------------------------------
create or replace function public.bootstrap_tenant(
  p_tenant_id   uuid,
  p_slug        text,
  p_name        text,
  p_plan_code   text,
  p_features    text[],
  p_limits      jsonb default '{}'::jsonb,
  p_currency    text default 'INR',
  p_timezone    text default 'Asia/Kolkata',
  p_country     text default 'IN'
) returns uuid       -- returns the default branch id
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_branch uuid;
  v_role record;
begin
  insert into public.tenants (id, slug, name, plan_code, features, limits)
  values (p_tenant_id, p_slug, p_name, p_plan_code, p_features, coalesce(p_limits, '{}'::jsonb))
  on conflict (id) do update set plan_code = excluded.plan_code, features = excluded.features, limits = excluded.limits;

  insert into public.business_profile (tenant_id, display_name, currency, timezone, country)
  values (p_tenant_id, p_name, p_currency, p_timezone, p_country)
  on conflict (tenant_id) do nothing;

  insert into public.branches (tenant_id, code, name, timezone)
  values (p_tenant_id, 'MAIN', 'Main branch', p_timezone)
  on conflict (tenant_id, code) do nothing;
  select id into v_branch from public.branches where tenant_id = p_tenant_id and code = 'MAIN';

  insert into public.branch_settings (branch_id, tenant_id) values (v_branch, p_tenant_id)
  on conflict (branch_id) do nothing;

  for v_role in
    select * from (values
      ('owner', 'Owner', true), ('admin', 'Admin', false), ('manager', 'Manager', false),
      ('cashier', 'Cashier', false), ('kitchen', 'Kitchen Staff', false),
      ('inventory_manager', 'Inventory Manager', false), ('delivery', 'Delivery Staff', false)
    ) as r(key, name, is_owner)
  loop
    insert into public.roles (tenant_id, key, name, is_system, is_owner)
    values (p_tenant_id, v_role.key, v_role.name, true, v_role.is_owner)
    on conflict (tenant_id, key) do nothing;
  end loop;

  insert into public.role_permissions (tenant_id, role_id, permission_key)
  select p_tenant_id, r.id, d.permission_key
    from app.default_role_permissions d
    join public.roles r on r.tenant_id = p_tenant_id and r.key = d.role_key
  on conflict do nothing;

  insert into public.tax_settings (tenant_id, name, rate_bps, components, is_default)
  values (p_tenant_id, 'GST 5%', 500, '[{"name":"CGST","rate_bps":250},{"name":"SGST","rate_bps":250}]', true)
  on conflict (tenant_id, name) do nothing;

  insert into public.expense_categories (tenant_id, code, name, cost_class, is_system) values
    (p_tenant_id, 'rent',           'Rent',           'operating', true),
    (p_tenant_id, 'electricity',    'Electricity',    'operating', true),
    (p_tenant_id, 'salary',         'Salary',         'payroll',   true),
    (p_tenant_id, 'raw_materials',  'Raw materials',  'cogs',      true),
    (p_tenant_id, 'maintenance',    'Maintenance',    'operating', true),
    (p_tenant_id, 'transportation', 'Transportation', 'operating', true),
    (p_tenant_id, 'marketing',      'Marketing',      'operating', true),
    (p_tenant_id, 'miscellaneous',  'Miscellaneous',  'operating', true)
  on conflict (tenant_id, code) do nothing;

  insert into public.loyalty_settings (tenant_id) values (p_tenant_id) on conflict do nothing;

  insert into public.notification_preferences (tenant_id, event_key, channel, is_enabled) values
    (p_tenant_id, 'order_ready', 'pickup_screen', true),
    (p_tenant_id, 'order_ready', 'whatsapp',      false),
    (p_tenant_id, 'order_ready', 'staff_alert',   false)
  on conflict do nothing;

  return v_branch;
end $$;

-- Owner membership is attached once the owner's auth user exists (invite accepted
-- or created by the provisioning worker).
create or replace function public.attach_tenant_owner(p_tenant_id uuid, p_user_id uuid, p_display_name text)
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_staff uuid;
begin
  insert into public.staff_profiles (tenant_id, user_id, role_id, display_name, status, joined_at)
  select p_tenant_id, p_user_id, r.id, p_display_name, 'active', current_date
    from public.roles r where r.tenant_id = p_tenant_id and r.key = 'owner'
  on conflict (tenant_id, user_id) do update set status = 'active'
  returning id into v_staff;
  return v_staff;
end $$;

-- Shared pools: the owner may already have an account (e.g. owns another cafe).
create or replace function public.find_auth_user_id(p_email text) returns uuid
language sql stable security definer set search_path = auth, pg_temp as $$
  select id from auth.users where lower(email) = lower(p_email) limit 1
$$;
revoke execute on function public.find_auth_user_id(text) from public, anon, authenticated;
grant execute on function public.find_auth_user_id(text) to service_role;

-- Control-plane → data-plane sync of status/plan (suspension, upgrades, grace expiry).
create or replace function public.sync_tenant_state(
  p_tenant_id uuid, p_status public.tenant_status, p_plan_code text, p_features text[], p_limits jsonb
) returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.tenants
     set status = p_status, plan_code = p_plan_code, features = p_features, limits = p_limits
   where id = p_tenant_id;
$$;

revoke execute on function public.bootstrap_tenant(uuid, text, text, text, text[], jsonb, text, text, text) from public, anon, authenticated;
revoke execute on function public.attach_tenant_owner(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.sync_tenant_state(uuid, public.tenant_status, text, text[], jsonb) from public, anon, authenticated;
grant execute on function public.bootstrap_tenant(uuid, text, text, text, text[], jsonb, text, text, text) to service_role;
grant execute on function public.attach_tenant_owner(uuid, uuid, text) to service_role;
grant execute on function public.sync_tenant_state(uuid, public.tenant_status, text, text[], jsonb) to service_role;

-- -----------------------------------------------------------------------------
-- Storage (only when running on Supabase, where the storage schema exists).
-- Object path convention: {tenant_id}/{area}/{uuid}.{ext}
-- -----------------------------------------------------------------------------
do $$
begin
  if to_regclass('storage.buckets') is null then
    raise notice 'storage schema not present; skipping bucket setup';
    return;
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
    ('menu-media', 'menu-media', true, 5242880, array['image/jpeg','image/png','image/webp']),
    ('tenant-private', 'tenant-private', false, 10485760, array['image/jpeg','image/png','image/webp','application/pdf'])
  on conflict (id) do nothing;

  execute $p$create policy "menu media write" on storage.objects for all to authenticated
    using (bucket_id = 'menu-media' and app.can_write(((storage.foldername(name))[1])::uuid, 'menu.manage'))
    with check (bucket_id = 'menu-media' and app.can_write(((storage.foldername(name))[1])::uuid, 'menu.manage'))$p$;
  execute $p$create policy "private read" on storage.objects for select to authenticated
    using (bucket_id = 'tenant-private' and app.is_tenant_member(((storage.foldername(name))[1])::uuid)
           and ((storage.foldername(name))[2] <> 'expenses' or app.has_permission(((storage.foldername(name))[1])::uuid, 'expenses.view')))$p$;
  execute $p$create policy "private write" on storage.objects for insert to authenticated
    with check (bucket_id = 'tenant-private' and (
      ((storage.foldername(name))[2] = 'expenses' and app.can_write(((storage.foldername(name))[1])::uuid, 'expenses.manage'))
      or ((storage.foldername(name))[2] = 'purchases' and app.can_write(((storage.foldername(name))[1])::uuid, 'purchases.manage'))))$p$;
end $$;
