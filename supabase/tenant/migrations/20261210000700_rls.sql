-- =============================================================================
-- 0007 Row Level Security, grants, realtime publication
--
-- Model
--   * anon: no direct table access at all. Customer QR ordering goes through
--     server route handlers that resolve the tenant from the QR token and
--     recompute every price server-side.
--   * authenticated: staff. Every row is filtered by app.has_permission(tenant_id, …)
--     which checks ACTIVE membership in an ACTIVE tenant. Branch-scoped tables
--     also check app.has_branch_access.
--   * Ledgers, payments and orders have NO write policies: they are written by
--     SECURITY DEFINER RPCs (which re-check permissions) or by the server with
--     the service role after its own authorization.
--   * service_role bypasses RLS (Supabase default) and is only ever used server-side.
-- =============================================================================

-- Trigger functions that touch other tables must not depend on the caller's RLS.
alter function app.apply_loyalty_transaction() security definer set search_path = public, pg_temp;
alter function app.apply_purchase_payment()    security definer set search_path = public, pg_temp;
alter function app.refunds_guard()             security definer set search_path = public, pg_temp;
alter function app.orders_before_write()       security definer set search_path = public, pg_temp;

-- Purchase-order approval requires its own permission (segregation of duties).
create or replace function app.purchase_orders_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is not null
     and new.status = 'approved'
     and (tg_op = 'INSERT' or old.status is distinct from 'approved') then
    if not app.has_permission(new.tenant_id, 'purchases.approve') then
      raise exception 'purchases.approve permission required' using errcode = 'insufficient_privilege';
    end if;
    new.approved_by := auth.uid();
    new.approved_at := now();
  end if;
  return new;
end $$;
create trigger purchase_orders_guard before insert or update on public.purchase_orders
  for each row execute function app.purchase_orders_guard();

create or replace function app.is_owner(p_tenant uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.staff_profiles s join public.roles r on r.id = s.role_id
                 where s.tenant_id = p_tenant and s.user_id = auth.uid() and s.status = 'active' and r.is_owner)
$$;

create or replace function app.role_is_owner(p_role uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select is_owner from public.roles where id = p_role), false)
$$;

-- -----------------------------------------------------------------------------
-- Generic policies:  (table, read permission, write permission or null, branch scoped)
-- -----------------------------------------------------------------------------
do $$
declare
  r record;
  v_read text;
  v_write text;
begin
  for r in
    select * from (values
      -- business & settings
      ('business_profile',        'dashboard.view',  'settings.manage',   false),
      ('branch_settings',         'dashboard.view',  'settings.manage',   true),
      ('business_hours',          'dashboard.view',  'settings.manage',   true),
      ('tax_settings',            'menu.view',       'settings.manage',   false),
      ('kitchen_stations',        'kitchen.view',    'settings.manage',   true),
      -- menu
      ('categories',              'menu.view',       'menu.manage',       false),
      ('products',                'menu.view',       'menu.manage',       false),
      ('product_branch_overrides','menu.view',       'menu.manage',       true),
      ('product_variants',        'menu.view',       'menu.manage',       false),
      ('addon_groups',            'menu.view',       'menu.manage',       false),
      ('addons',                  'menu.view',       'menu.manage',       false),
      ('product_addons',          'menu.view',       'menu.manage',       false),
      ('product_availability',    'menu.view',       'menu.manage',       false),
      -- tables
      ('restaurant_tables',       'tables.view',     'tables.manage',     true),
      ('qr_codes',                'tables.view',     'tables.manage',     true),
      ('table_sessions',          'tables.view',     'tables.manage',     true),
      ('reservations',            'tables.view',     'reservations.manage', true),
      -- CRM
      ('customers',               'customers.view',  'customers.manage',  false),
      ('customer_addresses',      'customers.view',  'customers.manage',  false),
      ('customer_notes',          'customers.view',  'customers.manage',  false),
      ('customer_feedback',       'feedback.view',   'customers.manage',  false),
      ('loyalty_settings',        'customers.view',  'loyalty.manage',    false),
      ('membership_tiers',        'customers.view',  'loyalty.manage',    false),
      ('loyalty_accounts',        'customers.view',  null,                false),
      ('coupons',                 'orders.view',     'loyalty.manage',    false),
      ('coupon_redemptions',      'orders.view',     null,                false),
      -- orders & kitchen (writes via RPC / server only)
      ('orders',                  'orders.view',     null,                true),
      ('order_items',             'orders.view',     null,                false),
      ('order_item_addons',       'orders.view',     null,                false),
      ('order_status_history',    'orders.view',     null,                false),
      ('kitchen_tickets',         'kitchen.view',    null,                true),
      -- payments (writes via server only)
      ('payments',                'payments.view',   null,                true),
      ('refunds',                 'payments.view',   null,                false),
      ('payment_reconciliation',  'reports.financial', null,              false),
      -- inventory
      ('ingredients',             'inventory.view',  'inventory.manage',  false),
      ('ingredient_stock',        'inventory.view',  null,                true),
      ('stock_batches',           'inventory.view',  'inventory.manage',  true),
      ('stock_movements',         'inventory.view',  null,                true),
      ('stock_adjustments',       'inventory.view',  'inventory.manage',  true),
      ('stock_adjustment_items',  'inventory.view',  'inventory.manage',  false),
      ('recipes',                 'inventory.view',  'recipes.manage',    false),
      ('recipe_ingredients',      'inventory.view',  'recipes.manage',    false),
      -- purchasing
      ('suppliers',               'suppliers.view',  'suppliers.manage',  false),
      ('purchase_orders',         'purchases.view',  'purchases.manage',  true),
      ('purchase_order_items',    'purchases.view',  'purchases.manage',  false),
      ('goods_receipts',          'purchases.view',  'purchases.manage',  true),
      ('goods_receipt_items',     'purchases.view',  'purchases.manage',  false),
      ('purchase_invoices',       'purchases.view',  'purchases.manage',  false),
      ('purchase_payments',       'purchases.view',  'purchases.manage',  false),
      -- finance
      ('expense_categories',      'expenses.view',   'expenses.manage',   false),
      ('expenses',                'expenses.view',   'expenses.manage',   true),
      ('expense_attachments',     'expenses.view',   'expenses.manage',   false),
      -- notifications
      ('whatsapp_templates',      'notifications.view', 'notifications.manage', false),
      ('notification_preferences','notifications.view', 'notifications.manage', false),
      ('notification_logs',       'notifications.view', null,             false),
      -- audit
      ('audit_logs',              'audit.view',      null,                false)
    ) as t(tbl, read_perm, write_perm, branch_scoped)
  loop
    execute format('alter table public.%I enable row level security', r.tbl);
    execute format('alter table public.%I force row level security', r.tbl);

    v_read := format('app.has_permission(tenant_id, %L)', r.read_perm);
    if r.branch_scoped then
      v_read := v_read || ' and app.has_branch_access(tenant_id, branch_id)';
    end if;
    execute format('create policy %I on public.%I for select to authenticated using (%s)',
                   r.tbl || '_read', r.tbl, v_read);

    if r.write_perm is not null then
      v_write := format('app.can_write(tenant_id, %L)', r.write_perm);
      if r.branch_scoped then
        v_write := v_write || ' and app.has_branch_access(tenant_id, branch_id)';
      end if;
      execute format('create policy %I on public.%I for insert to authenticated with check (%s)',
                     r.tbl || '_insert', r.tbl, v_write);
      execute format('create policy %I on public.%I for update to authenticated using (%s) with check (%s)',
                     r.tbl || '_update', r.tbl, v_write, v_write);
      execute format('create policy %I on public.%I for delete to authenticated using (%s)',
                     r.tbl || '_delete', r.tbl, v_write);
    end if;
  end loop;
end $$;

-- Append-only ledgers: staff may insert manual adjustments (loyalty), never edit.
create policy loyalty_transactions_read on public.loyalty_transactions for select to authenticated
  using (app.has_permission(tenant_id, 'customers.view'));
create policy loyalty_transactions_adjust on public.loyalty_transactions for insert to authenticated
  with check (app.can_write(tenant_id, 'loyalty.manage') and kind = 'adjust' and created_by = auth.uid());
alter table public.loyalty_transactions enable row level security;
alter table public.loyalty_transactions force row level security;

alter table public.customer_consents enable row level security;
alter table public.customer_consents force row level security;
create policy customer_consents_read on public.customer_consents for select to authenticated
  using (app.has_permission(tenant_id, 'customers.view'));
create policy customer_consents_insert on public.customer_consents for insert to authenticated
  with check (app.can_write(tenant_id, 'customers.manage') and source in ('staff', 'pos'));

-- -----------------------------------------------------------------------------
-- Special cases
-- -----------------------------------------------------------------------------
alter table public.tenants enable row level security;
alter table public.tenants force row level security;
create policy tenants_member_read on public.tenants for select to authenticated
  using (app.is_tenant_member(id));

alter table public.profiles enable row level security;
alter table public.profiles force row level security;
create policy profiles_self_read on public.profiles for select to authenticated
  using (id = auth.uid() or exists (
    select 1 from public.staff_profiles me
    join public.staff_profiles them on them.tenant_id = me.tenant_id
    where me.user_id = auth.uid() and me.status = 'active' and them.user_id = profiles.id
      and app.has_permission(me.tenant_id, 'staff.view')));
create policy profiles_self_update on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

alter table public.permissions enable row level security;
create policy permissions_read on public.permissions for select to authenticated using (true);

alter table public.roles enable row level security;
alter table public.roles force row level security;
create policy roles_read on public.roles for select to authenticated
  using (app.is_tenant_member(tenant_id));
create policy roles_write on public.roles for all to authenticated
  using (app.can_write(tenant_id, 'staff.manage') and not is_owner and not is_system)
  with check (app.can_write(tenant_id, 'staff.manage') and not is_owner and not is_system);

alter table public.role_permissions enable row level security;
alter table public.role_permissions force row level security;
create policy role_permissions_read on public.role_permissions for select to authenticated
  using (app.is_tenant_member(tenant_id));
-- Only owners edit permission sets (prevents a manager granting themselves more).
create policy role_permissions_write on public.role_permissions for all to authenticated
  using (app.is_owner(tenant_id) and app.can_write(tenant_id, 'staff.manage'))
  with check (app.is_owner(tenant_id) and app.can_write(tenant_id, 'staff.manage'));

alter table public.branches enable row level security;
alter table public.branches force row level security;
create policy branches_read on public.branches for select to authenticated
  using (app.is_tenant_member(tenant_id) and app.has_branch_access(tenant_id, id));
create policy branches_write on public.branches for all to authenticated
  using (app.can_write(tenant_id, 'branches.manage'))
  with check (app.can_write(tenant_id, 'branches.manage'));

alter table public.staff_profiles enable row level security;
alter table public.staff_profiles force row level security;
create policy staff_profiles_read on public.staff_profiles for select to authenticated
  using (user_id = auth.uid() or app.has_permission(tenant_id, 'staff.view'));
-- Staff managers cannot create/edit/remove owners, and cannot edit themselves.
create policy staff_profiles_insert on public.staff_profiles for insert to authenticated
  with check (app.can_write(tenant_id, 'staff.manage')
              and (not app.role_is_owner(role_id) or app.is_owner(tenant_id)));
create policy staff_profiles_update on public.staff_profiles for update to authenticated
  using (app.can_write(tenant_id, 'staff.manage') and user_id <> auth.uid()
         and (not app.role_is_owner(role_id) or app.is_owner(tenant_id)))
  with check (app.can_write(tenant_id, 'staff.manage')
              and (not app.role_is_owner(role_id) or app.is_owner(tenant_id)));

do $$
declare t text;
begin
  foreach t in array array['staff_shifts', 'staff_sessions'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format($p$create policy %I on public.%I for select to authenticated
      using (app.has_permission(tenant_id, 'staff.view')
             or staff_id in (select id from public.staff_profiles where user_id = auth.uid()))$p$, t || '_read', t);
    execute format($p$create policy %I on public.%I for all to authenticated
      using (app.can_write(tenant_id, 'staff.manage')) with check (app.can_write(tenant_id, 'staff.manage'))$p$,
      t || '_write', t);
  end loop;
end $$;

alter table public.units enable row level security;
create policy units_read on public.units for select to authenticated
  using (tenant_id is null or app.is_tenant_member(tenant_id));
create policy units_write on public.units for all to authenticated
  using (tenant_id is not null and app.can_write(tenant_id, 'inventory.manage'))
  with check (tenant_id is not null and app.can_write(tenant_id, 'inventory.manage'));

-- Service-only tables: RLS on, no policies => only service_role can touch them.
alter table public.order_counters        enable row level security;
alter table public.payment_webhooks      enable row level security;
alter table public.notification_webhooks enable row level security;
alter table public.outbox_events         enable row level security;

-- -----------------------------------------------------------------------------
-- Grants
-- -----------------------------------------------------------------------------
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
alter default privileges in schema public revoke all on tables from anon;

grant usage on schema app to authenticated, service_role;
revoke execute on all functions in schema app from public;
grant execute on function
  app.is_tenant_member(uuid), app.has_permission(uuid, text), app.can_write(uuid, text),
  app.has_branch_access(uuid, uuid), app.has_feature(uuid, text), app.is_owner(uuid),
  app.role_is_owner(uuid), app.actor_id(), app.actor_type(), app.convert_qty(numeric, uuid, uuid)
  to authenticated, service_role;
grant execute on all functions in schema app to service_role;

revoke execute on function public.transition_order(uuid, public.order_status, text) from public, anon;
grant execute on function public.transition_order(uuid, public.order_status, text) to authenticated, service_role;
revoke execute on function public.claim_outbox_events(integer, integer) from public, anon, authenticated;
grant execute on function public.claim_outbox_events(integer, integer) to service_role;

-- -----------------------------------------------------------------------------
-- Realtime: KDS and live dashboard. Realtime enforces the SELECT policies above.
-- -----------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.kitchen_tickets, public.orders;
  end if;
end $$;
