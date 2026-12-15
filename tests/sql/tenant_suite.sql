-- =============================================================================
-- Tenant data-plane test suite.
-- Runs against a database with supabase-stub.sql + all tenant migrations.
-- Every check raises an exception on failure (psql ON_ERROR_STOP aborts).
-- =============================================================================
\set QUIET on
set client_min_messages = warning;

create schema tst;
grant usage on schema tst to authenticated, anon;

create function tst.expect_error(p_sql text, p_state text, p_label text) returns void
language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlstate = p_state then
      raise warning 'PASS  %', p_label;
      return;
    end if;
    raise exception 'FAIL  %: expected SQLSTATE % but got % (%)', p_label, p_state, sqlstate, sqlerrm;
  end;
  raise exception 'FAIL  %: expected SQLSTATE % but statement succeeded', p_label, p_state;
end $$;

create function tst.eq(p_actual numeric, p_expected numeric, p_label text) returns void
language plpgsql as $$
begin
  if p_actual is distinct from p_expected then
    raise exception 'FAIL  %: expected % got %', p_label, p_expected, p_actual;
  end if;
  raise warning 'PASS  %', p_label;
end $$;
grant execute on all functions in schema tst to authenticated, anon;

-- -----------------------------------------------------------------------------
-- Fixtures (as superuser, i.e. the provisioning worker)
-- -----------------------------------------------------------------------------
insert into auth.users (id, email, raw_user_meta_data) values
  ('a0000000-0000-0000-0000-000000000001', 'owner@cafe-a.test',   '{"full_name":"Owner A"}'),
  ('a0000000-0000-0000-0000-000000000002', 'kitchen@cafe-a.test', '{}'),
  ('a0000000-0000-0000-0000-000000000003', 'cashier@cafe-a.test', '{}'),
  ('a0000000-0000-0000-0000-000000000004', 'manager@cafe-a.test', '{}'),
  ('b0000000-0000-0000-0000-000000000001', 'owner@cafe-b.test',   '{}');

select public.bootstrap_tenant('00000000-0000-0000-0000-00000000000a', 'cafe-a', 'Cafe A', 'starter', '{qr_ordering,pos,orders,menu,tables,basic_reports,kitchen_display,inventory,recipes,suppliers,expenses,crm,loyalty,whatsapp,advanced_reports,staff_management,multi_branch,advanced_permissions}');
select public.bootstrap_tenant('00000000-0000-0000-0000-00000000000b', 'cafe-b', 'Cafe B', 'starter', '{qr_ordering,pos,orders,menu,tables,basic_reports,kitchen_display,inventory,recipes,suppliers,expenses,crm,loyalty,whatsapp,advanced_reports,staff_management,multi_branch,advanced_permissions}');
-- idempotent retry
select public.bootstrap_tenant('00000000-0000-0000-0000-00000000000a', 'cafe-a', 'Cafe A', 'starter', '{qr_ordering,pos,orders,menu,tables,basic_reports,kitchen_display,inventory,recipes,suppliers,expenses,crm,loyalty,whatsapp,advanced_reports,staff_management,multi_branch,advanced_permissions}');

select public.attach_tenant_owner('00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000001', 'Owner A');
select public.attach_tenant_owner('00000000-0000-0000-0000-00000000000b', 'b0000000-0000-0000-0000-000000000001', 'Owner B');

insert into public.staff_profiles (tenant_id, user_id, role_id, display_name, status)
select '00000000-0000-0000-0000-00000000000a', u.id, r.id, u.name, 'active'
from (values ('a0000000-0000-0000-0000-000000000002'::uuid, 'kitchen', 'Kitchen A'),
             ('a0000000-0000-0000-0000-000000000003'::uuid, 'cashier', 'Cashier A'),
             ('a0000000-0000-0000-0000-000000000004'::uuid, 'manager', 'Manager A')) u(id, role, name)
join public.roles r on r.tenant_id = '00000000-0000-0000-0000-00000000000a' and r.key = u.role;

-- Menu, tables, inventory for both tenants
insert into public.categories (id, tenant_id, name, slug) values
  ('c000000a-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'Burgers', 'burgers'),
  ('c000000b-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000b', 'Coffee',  'coffee');
insert into public.products (id, tenant_id, category_id, name, base_price_minor, food_type) values
  ('d000000a-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'c000000a-0000-0000-0000-000000000001', 'Classic Chicken Burger', 15000, 'non_veg'),
  ('d000000b-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000b', 'c000000b-0000-0000-0000-000000000001', 'Flat White', 18000, 'veg');

insert into public.restaurant_tables (id, tenant_id, branch_id, label)
select 'e000000a-0000-0000-0000-000000000005', '00000000-0000-0000-0000-00000000000a', id, 'T05'
from public.branches where tenant_id = '00000000-0000-0000-0000-00000000000a';

insert into public.ingredients (id, tenant_id, name, unit_id, last_cost_minor)
select v.id, '00000000-0000-0000-0000-00000000000a', v.name, u.id, v.cost
from (values ('f000000a-0000-0000-0000-000000000001'::uuid, 'Burger bun', 'pc', 1000),
             ('f000000a-0000-0000-0000-000000000002'::uuid, 'Burger sauce', 'l', 20000)) v(id, name, unit, cost)
join public.units u on u.tenant_id is null and u.code = v.unit;

insert into public.recipes (id, tenant_id, product_id) values
  ('ac00000a-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'd000000a-0000-0000-0000-000000000001');
insert into public.recipe_ingredients (tenant_id, recipe_id, ingredient_id, quantity, unit_id)
select '00000000-0000-0000-0000-00000000000a', 'ac00000a-0000-0000-0000-000000000001', v.ing, v.qty, u.id
from (values ('f000000a-0000-0000-0000-000000000001'::uuid, 1, 'pc'),
             ('f000000a-0000-0000-0000-000000000002'::uuid, 20, 'ml')) v(ing, qty, unit)
join public.units u on u.tenant_id is null and u.code = v.unit;

insert into public.stock_movements (tenant_id, branch_id, ingredient_id, movement_type, quantity)
select '00000000-0000-0000-0000-00000000000a', b.id, v.ing, 'opening', v.qty
from public.branches b,
     (values ('f000000a-0000-0000-0000-000000000001'::uuid, 10), ('f000000a-0000-0000-0000-000000000002'::uuid, 1)) v(ing, qty)
where b.tenant_id = '00000000-0000-0000-0000-00000000000a';

-- One confirmed (paid) order per tenant, items in the same transaction.
begin;
insert into public.orders (id, tenant_id, branch_id, order_type, source, status, table_id,
                           subtotal_minor, tax_minor, total_minor, idempotency_key)
select '0a000000-0000-0000-0000-000000000001', tenant_id, id, 'dine_in', 'qr', 'confirmed',
       'e000000a-0000-0000-0000-000000000005', 30000, 1500, 31500, 'checkout-a-1'
from public.branches where tenant_id = '00000000-0000-0000-0000-00000000000a';
insert into public.order_items (tenant_id, order_id, product_id, product_name, unit_price_minor, quantity,
                                line_subtotal_minor, tax_rate_bps, tax_minor, line_total_minor, notes)
values ('00000000-0000-0000-0000-00000000000a', '0a000000-0000-0000-0000-000000000001',
        'd000000a-0000-0000-0000-000000000001', 'Classic Chicken Burger', 15000, 2, 30000, 500, 1500, 31500, 'no onion');
insert into public.orders (id, tenant_id, branch_id, order_type, source, status,
                           subtotal_minor, total_minor, idempotency_key)
select '0b000000-0000-0000-0000-000000000001', tenant_id, id, 'takeaway', 'qr', 'confirmed', 18000, 18000, 'checkout-b-1'
from public.branches where tenant_id = '00000000-0000-0000-0000-00000000000b';
insert into public.order_items (tenant_id, order_id, product_id, product_name, unit_price_minor, quantity,
                                line_subtotal_minor, line_total_minor)
values ('00000000-0000-0000-0000-00000000000b', '0b000000-0000-0000-0000-000000000001',
        'd000000b-0000-0000-0000-000000000001', 'Flat White', 18000, 1, 18000, 18000);
commit;

insert into public.customers (id, tenant_id, name, phone) values
  ('cc00000a-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'Asha', '+919800000001'),
  ('cc00000b-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000b', 'Ravi', '+919800000002');

\echo '-- schema invariants'
do $$ begin
  perform tst.eq((select count(*) from pg_tables where schemaname = 'public' and not rowsecurity), 0,
                 'every public table has RLS enabled');
  perform tst.eq((select count(*) from public.roles where tenant_id = '00000000-0000-0000-0000-00000000000a'), 7,
                 'bootstrap is idempotent (7 system roles, not 14)');
  perform tst.eq((select order_number from public.orders where id = '0a000000-0000-0000-0000-000000000001'), 1,
                 'order numbers start at 1 per branch per day');
  perform tst.eq((select count(*) from public.kitchen_tickets), 2, 'confirmed orders create kitchen tickets');
  perform tst.eq((select jsonb_array_length(items) from public.kitchen_tickets
                  where order_id = '0a000000-0000-0000-0000-000000000001'), 1,
                 'kitchen ticket includes items inserted in the same transaction');
  perform tst.eq((select count(*) from public.outbox_events), 2, 'order events written to the outbox');
end $$;

select tst.expect_error($$
  insert into public.order_items (tenant_id, order_id, product_id, product_name, unit_price_minor, quantity, line_subtotal_minor, line_total_minor)
  values ('00000000-0000-0000-0000-00000000000a', '0a000000-0000-0000-0000-000000000001',
          'd000000b-0000-0000-0000-000000000001', 'Cafe B product', 1, 1, 1, 1)$$,
  '23503', 'composite FKs block cross-tenant references even for privileged writers');

select tst.expect_error($$
  insert into public.orders (tenant_id, branch_id, order_type, source, subtotal_minor, total_minor, idempotency_key)
  select tenant_id, id, 'takeaway', 'qr', 10000, 1, 'bad-total' from public.branches where tenant_id = '00000000-0000-0000-0000-00000000000a'$$,
  '23514', 'order total must equal its components');

select tst.expect_error($$
  insert into public.orders (tenant_id, branch_id, order_type, source, subtotal_minor, total_minor, idempotency_key)
  select tenant_id, id, 'takeaway', 'qr', 100, 100, 'checkout-a-1' from public.branches where tenant_id = '00000000-0000-0000-0000-00000000000a'$$,
  '23505', 'checkout idempotency key prevents duplicate orders');

-- -----------------------------------------------------------------------------
\echo '-- tenant isolation: Owner A'
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
do $$ begin
  perform tst.eq((select count(*) from public.tenants), 1, 'owner A sees only own tenant row');
  perform tst.eq((select count(*) from public.orders), 1, 'owner A sees only own orders');
  perform tst.eq((select count(*) from public.orders where tenant_id = '00000000-0000-0000-0000-00000000000b'), 0,
                 'owner A cannot read Cafe B orders even when filtering for them');
  perform tst.eq((select count(*) from public.products), 1, 'owner A sees only own products');
  perform tst.eq((select count(*) from public.customers), 1, 'owner A sees only own customers');
  perform tst.eq((select count(*) from public.kitchen_tickets), 1, 'owner A sees only own kitchen tickets');
  perform tst.eq((select count(*) from public.staff_profiles), 4, 'owner A sees own staff only');
end $$;
select tst.expect_error($$
  insert into public.products (tenant_id, category_id, name, base_price_minor)
  values ('00000000-0000-0000-0000-00000000000b', 'c000000b-0000-0000-0000-000000000001', 'Injected', 1)$$,
  '42501', 'owner A cannot insert into Cafe B');
do $$
declare n int;
begin
  update public.products set base_price_minor = 1 where tenant_id = '00000000-0000-0000-0000-00000000000b';
  get diagnostics n = row_count;
  perform tst.eq(n, 0, 'owner A cannot update Cafe B products');
  delete from public.customers where tenant_id = '00000000-0000-0000-0000-00000000000b';
  get diagnostics n = row_count;
  perform tst.eq(n, 0, 'owner A cannot delete Cafe B customers');
end $$;
do $$
declare n int;
begin
  update public.orders set status = 'completed' where id = '0a000000-0000-0000-0000-000000000001';
  get diagnostics n = row_count;
  perform tst.eq(n, 0, 'orders cannot be updated directly (only via transition_order RPC)');
end $$;
rollback;

-- -----------------------------------------------------------------------------
\echo '-- role permissions: kitchen staff'
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000002"}', true);
do $$ begin
  perform tst.eq((select count(*) from public.orders), 0, 'kitchen cannot read orders (financial data)');
  perform tst.eq((select count(*) from public.payments), 0, 'kitchen cannot read payments');
  perform tst.eq((select count(*) from public.customers), 0, 'kitchen cannot read customers');
  perform tst.eq((select count(*) from public.kitchen_tickets), 1, 'kitchen reads its own kitchen tickets');
  perform tst.eq((select count(*) from public.audit_logs), 0, 'kitchen cannot read audit log');
end $$;
select tst.expect_error($$select public.transition_order('0a000000-0000-0000-0000-000000000001', 'ready')$$,
  '23514', 'illegal transition confirmed -> ready rejected');
select public.transition_order('0a000000-0000-0000-0000-000000000001', 'accepted');
select public.transition_order('0a000000-0000-0000-0000-000000000001', 'preparing');
select tst.expect_error($$select public.transition_order('0a000000-0000-0000-0000-000000000001', 'cancelled', 'x')$$,
  '42501', 'kitchen cannot cancel orders');
select tst.expect_error($$select public.transition_order('0b000000-0000-0000-0000-000000000001', 'accepted')$$,
  '42501', 'kitchen A cannot touch Cafe B orders through the RPC');
select public.transition_order('0a000000-0000-0000-0000-000000000001', 'ready');
select tst.expect_error($$select public.transition_order('0a000000-0000-0000-0000-000000000001', 'completed')$$,
  '42501', 'kitchen cannot complete (handover is cashier/manager)');
commit;
do $$ begin
  perform tst.eq((select count(*) from public.kitchen_tickets where status = 'ready'), 1,
                 'kitchen ticket mirrors status (synced at commit)');
end $$;

\echo '-- cashier completes; inventory deducted on completion'
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000003"}', true);
select public.transition_order('0a000000-0000-0000-0000-000000000001', 'completed');
do $$ begin
  perform tst.eq((select count(*) from public.expenses), 0, 'cashier cannot read expenses');
  perform tst.eq((select count(*) from public.audit_logs), 0, 'cashier cannot read audit log');
end $$;
do $$
declare n int;
begin
  update public.staff_profiles set status = 'suspended' where user_id = 'a0000000-0000-0000-0000-000000000001';
  get diagnostics n = row_count;
  perform tst.eq(n, 0, 'cashier cannot suspend the owner');
end $$;
commit;

\echo '-- inventory ledger'
do $$ begin
  perform tst.eq((select quantity from public.ingredient_stock where ingredient_id = 'f000000a-0000-0000-0000-000000000001'), 8,
                 'buns: 10 - 2 burgers x 1 pc = 8');
  perform tst.eq((select quantity from public.ingredient_stock where ingredient_id = 'f000000a-0000-0000-0000-000000000002'), 0.96,
                 'sauce: 1 l - 2 x 20 ml = 0.96 l (unit conversion)');
  perform app.deduct_inventory_for_order('0a000000-0000-0000-0000-000000000001');
  perform tst.eq((select quantity from public.ingredient_stock where ingredient_id = 'f000000a-0000-0000-0000-000000000001'), 8,
                 'deduction is idempotent (retry does not double-deduct)');
  perform tst.eq((select count(*) from public.order_status_history where order_id = '0a000000-0000-0000-0000-000000000001'), 5,
                 'status history: confirmed, accepted, preparing, ready, completed');
  perform tst.eq((select count(*) from public.order_status_history
                  where order_id = '0a000000-0000-0000-0000-000000000001'
                    and to_status = 'accepted' and actor_id = 'a0000000-0000-0000-0000-000000000002'), 1,
                 'status history records the acting staff member');
  perform tst.eq((select round(cost_minor) from public.recipe_costs where product_id = 'd000000a-0000-0000-0000-000000000001'), 1400,
                 'recipe food cost: 1 bun (1000) + 20 ml sauce (0.02 l x 20000) = 1400');
end $$;
select tst.expect_error($$update public.stock_movements set quantity = 100$$, 'P0001', 'stock ledger is append-only');
select tst.expect_error($$delete from public.order_status_history$$, 'P0001', 'status history is append-only');
select tst.expect_error($$
  update public.orders set total_minor = 1, subtotal_minor = 1 where id = '0a000000-0000-0000-0000-000000000001'$$,
  '23514', 'amounts locked after confirmation, even for service role');

update public.business_profile set allow_negative_stock = false where tenant_id = '00000000-0000-0000-0000-00000000000a';
select tst.expect_error($$
  insert into public.stock_movements (tenant_id, branch_id, ingredient_id, movement_type, quantity)
  select tenant_id, id, 'f000000a-0000-0000-0000-000000000001', 'wastage', -100 from public.branches where tenant_id = '00000000-0000-0000-0000-00000000000a'$$,
  '23514', 'negative stock rejected when tenant disallows it');

\echo '-- loyalty ledger'
insert into public.loyalty_accounts (id, tenant_id, customer_id) values
  ('1a000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'cc00000a-0000-0000-0000-000000000001');
insert into public.loyalty_transactions (tenant_id, account_id, kind, points, order_id, source_key, balance_after)
values ('00000000-0000-0000-0000-00000000000a', '1a000000-0000-0000-0000-000000000001', 'earn', 315,
        '0a000000-0000-0000-0000-000000000001', 'order:0a000000-0000-0000-0000-000000000001:earn', 0);
select tst.expect_error($$
  insert into public.loyalty_transactions (tenant_id, account_id, kind, points, source_key, balance_after)
  values ('00000000-0000-0000-0000-00000000000a', '1a000000-0000-0000-0000-000000000001', 'earn', 315,
          'order:0a000000-0000-0000-0000-000000000001:earn', 0)$$,
  '23505', 'duplicate loyalty credit rejected (idempotent source_key)');
select tst.expect_error($$
  insert into public.loyalty_transactions (tenant_id, account_id, kind, points, source_key, balance_after)
  values ('00000000-0000-0000-0000-00000000000a', '1a000000-0000-0000-0000-000000000001', 'redeem', -1000, 'redeem:x', 0)$$,
  '23514', 'redeeming more points than the balance is rejected');
do $$ begin
  perform tst.eq((select points_balance from public.loyalty_accounts where id = '1a000000-0000-0000-0000-000000000001'), 315,
                 'loyalty balance maintained from ledger');
end $$;

\echo '-- payments'
insert into public.payment_webhooks (tenant_id, provider, event_id, event_type, signature_valid, payload)
values ('00000000-0000-0000-0000-00000000000a', 'razorpay', 'evt_1', 'payment.captured', true, '{}')
on conflict (provider, event_id) do nothing;
insert into public.payment_webhooks (tenant_id, provider, event_id, event_type, signature_valid, payload)
values ('00000000-0000-0000-0000-00000000000a', 'razorpay', 'evt_1', 'payment.captured', true, '{}')
on conflict (provider, event_id) do nothing;
do $$ begin
  perform tst.eq((select count(*) from public.payment_webhooks), 1, 'duplicate webhook delivery stored once');
end $$;
select tst.expect_error($$
  insert into public.payments (tenant_id, branch_id, order_id, method, provider, amount_minor, status, idempotency_key)
  select o.tenant_id, o.branch_id, o.id, 'upi', 'razorpay', 31500, 'captured', 'pay-unverified'
  from public.orders o where o.id = '0a000000-0000-0000-0000-000000000001'$$,
  '23514', 'a payment cannot be captured without server verification');
insert into public.payments (id, tenant_id, branch_id, order_id, method, provider, provider_payment_id, provider_environment, amount_minor,
                             status, verification_source, verified_at, idempotency_key)
select 'ba000000-0000-0000-0000-000000000001', o.tenant_id, o.branch_id, o.id, 'upi', 'razorpay', 'pay_123', 'sandbox', 31500,
       'captured', 'webhook', now(), 'pay-1'
from public.orders o where o.id = '0a000000-0000-0000-0000-000000000001';
insert into public.refunds (tenant_id, payment_id, order_id, amount_minor, reason, idempotency_key)
values ('00000000-0000-0000-0000-00000000000a', 'ba000000-0000-0000-0000-000000000001',
        '0a000000-0000-0000-0000-000000000001', 30000, 'cold food', 'refund-1');
select tst.expect_error($$
  insert into public.refunds (tenant_id, payment_id, order_id, amount_minor, reason, idempotency_key)
  values ('00000000-0000-0000-0000-00000000000a', 'ba000000-0000-0000-0000-000000000001',
          '0a000000-0000-0000-0000-000000000001', 1501, 'again', 'refund-2')$$,
  '23514', 'refunds cannot exceed the captured amount');

-- -----------------------------------------------------------------------------
\echo '-- privilege escalation guards: manager'
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000004"}', true);
select tst.expect_error($$
  insert into public.role_permissions (tenant_id, role_id, permission_key)
  select tenant_id, id, 'audit.view' from public.roles where key = 'manager'$$,
  '42501', 'manager cannot grant permissions to roles');
select tst.expect_error($$
  insert into public.staff_profiles (tenant_id, user_id, role_id, display_name)
  select tenant_id, 'b0000000-0000-0000-0000-000000000001', id, 'Sneaky owner' from public.roles where key = 'owner'$$,
  '42501', 'manager cannot create an owner');
select tst.expect_error($$
  insert into public.purchase_orders (tenant_id, branch_id, supplier_id, po_number, status)
  values ('00000000-0000-0000-0000-00000000000a', (select id from public.branches limit 1), gen_random_uuid(), 'PO-1', 'approved')$$,
  '42501', 'manager without purchases.approve cannot approve a PO');
rollback;

\echo '-- anonymous access'
begin;
set local role anon;
select tst.expect_error($$select count(*) from public.products$$, '42501', 'anon has no table privileges');
select tst.expect_error($$select public.transition_order('0b000000-0000-0000-0000-000000000001', 'accepted')$$,
  '42501', 'anon cannot call order RPCs');
rollback;

\echo '-- suspension cuts off access'
select public.sync_tenant_state('00000000-0000-0000-0000-00000000000a', 'suspended', 'starter', '{}', '{}');
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
do $$ begin
  perform tst.eq((select count(*) from public.orders), 0, 'suspended tenant: owner reads nothing');
end $$;
rollback;
select public.sync_tenant_state('00000000-0000-0000-0000-00000000000a', 'read_only', 'starter', '{}', '{}');
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
do $$ begin
  perform tst.eq((select count(*) from public.orders), 1, 'read-only (grace period) tenant can still read');
end $$;
select tst.expect_error($$
  insert into public.categories (tenant_id, name, slug) values ('00000000-0000-0000-0000-00000000000a', 'New', 'new')$$,
  '42501', 'read-only (grace period) tenant cannot write');
rollback;

\echo '-- outbox claim (service worker)'
do $$ begin
  perform tst.eq((select count(*) from public.claim_outbox_events(100, 30)), 6, 'worker claims all pending outbox events');
  perform tst.eq((select count(*) from public.claim_outbox_events(100, 30)), 0, 'leased events are not handed out twice');
end $$;

\echo '-- audit trail'
select public.sync_tenant_state('00000000-0000-0000-0000-00000000000a', 'active', 'starter', '{qr_ordering,pos,orders,menu,tables,basic_reports,kitchen_display,inventory,recipes,suppliers,expenses,crm,loyalty,whatsapp,advanced_reports,staff_management,multi_branch}', '{}');
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000004"}', true);
update public.products set base_price_minor = 16000 where id = 'd000000a-0000-0000-0000-000000000001';
commit;
do $$ begin
  perform tst.eq((select count(*) from public.audit_logs
                  where entity_type = 'products' and action = 'products.update'
                    and actor_id = 'a0000000-0000-0000-0000-000000000004'
                    and (before_data->>'base_price_minor')::int = 15000
                    and (after_data->>'base_price_minor')::int = 16000), 1,
                 'price change audited with actor, before and after');
end $$;

-- =============================================================================
-- Phase 2: limits, escalation guards, PINs, invites, atomic helpers
-- =============================================================================
\echo '-- phase 2 fixtures'
select public.sync_tenant_state('00000000-0000-0000-0000-00000000000a', 'active', 'starter', '{qr_ordering,pos,orders,menu,tables,basic_reports,kitchen_display,inventory,recipes,suppliers,expenses,crm,loyalty,whatsapp,advanced_reports,staff_management,multi_branch}', '{}');
insert into auth.users (id, email) values
  ('a0000000-0000-0000-0000-000000000005', 'admin@cafe-a.test'),
  ('a0000000-0000-0000-0000-000000000006', 'lead@cafe-a.test'),
  ('a0000000-0000-0000-0000-000000000007', 'new1@cafe-a.test'),
  ('a0000000-0000-0000-0000-000000000008', 'new2@cafe-a.test'),
  ('a0000000-0000-0000-0000-000000000009', 'new3@cafe-a.test');
insert into public.roles (id, tenant_id, key, name) values
  ('70000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'shift_lead', 'Shift lead'),
  ('70000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000a', 'viewer', 'Menu viewer');
insert into public.role_permissions (tenant_id, role_id, permission_key) values
  ('00000000-0000-0000-0000-00000000000a', '70000000-0000-0000-0000-000000000001', 'staff.manage'),
  ('00000000-0000-0000-0000-00000000000a', '70000000-0000-0000-0000-000000000001', 'staff.view'),
  ('00000000-0000-0000-0000-00000000000a', '70000000-0000-0000-0000-000000000001', 'menu.view'),
  ('00000000-0000-0000-0000-00000000000a', '70000000-0000-0000-0000-000000000002', 'menu.view');
insert into public.branches (id, tenant_id, code, name) values
  ('b2000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000a', 'SECOND', 'Second branch');
insert into public.staff_profiles (tenant_id, user_id, role_id, display_name, status, branch_ids)
select '00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000005', r.id, 'Admin A', 'active',
       array[(select id from public.branches where tenant_id = '00000000-0000-0000-0000-00000000000a' and code = 'MAIN')]
  from public.roles r where r.tenant_id = '00000000-0000-0000-0000-00000000000a' and r.key = 'admin';
insert into public.staff_profiles (tenant_id, user_id, role_id, display_name, status)
values ('00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000006', '70000000-0000-0000-0000-000000000001', 'Lead A', 'active');

do $$ begin
  perform tst.eq((select count(*) from public.staff_profiles where email = 'owner@cafe-a.test'), 1, 'staff email snapshot filled from auth.users');
end $$;

\echo '-- escalation guards (shift lead: staff.manage + staff.view + menu.view)'
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000006"}', true);
select tst.expect_error($q$insert into public.staff_profiles (tenant_id, user_id, role_id, display_name, status)
  select '00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000007', id, 'X Y', 'invited'
  from public.roles where tenant_id = '00000000-0000-0000-0000-00000000000a' and key = 'cashier'$q$,
  '42501', 'cannot assign a role with permissions the inviter lacks');
select tst.expect_error($q$insert into public.staff_profiles (tenant_id, user_id, role_id, display_name, status)
  select '00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000007', id, 'X Y', 'invited'
  from public.roles where tenant_id = '00000000-0000-0000-0000-00000000000a' and key = 'owner'$q$,
  '42501', 'non-owner cannot assign the owner role');
insert into public.staff_profiles (tenant_id, user_id, role_id, display_name, status)
values ('00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000007', '70000000-0000-0000-0000-000000000002', 'New One', 'invited');
do $$
declare n int;
begin
  update public.staff_profiles set status = 'suspended' where user_id = 'a0000000-0000-0000-0000-000000000003';
  get diagnostics n = row_count;
  perform tst.eq(n, 0, 'cannot suspend staff whose role exceeds own permissions');
  update public.staff_profiles set display_name = 'Lead Self' where user_id = 'a0000000-0000-0000-0000-000000000006';
  get diagnostics n = row_count;
  perform tst.eq(n, 0, 'cannot edit own staff profile');
end $$;
select tst.expect_error($q$select pos_pin_hash from public.staff_profiles$q$, '42501', 'PIN hash column is not readable');
do $$ begin
  perform tst.eq((public.check_staff_assignment('00000000-0000-0000-0000-00000000000a',
    (select id from public.roles where tenant_id = '00000000-0000-0000-0000-00000000000a' and key = 'cashier'), null) = 'role_not_assignable')::int, 1,
    'invite pre-check reports a role the inviter cannot assign');
  perform tst.eq((public.check_staff_assignment('00000000-0000-0000-0000-00000000000a', '70000000-0000-0000-0000-000000000002', null) is null)::int, 1,
    'invite pre-check allows an assignable role');
end $$;
select tst.expect_error($q$update public.staff_profiles set email = 'x@y.z' where user_id = 'a0000000-0000-0000-0000-000000000007'$q$,
  '42501', 'email snapshot is not writable');
commit;

\echo '-- escalation guards (branch-restricted admin)'
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000005"}', true);
select tst.expect_error($q$insert into public.staff_profiles (tenant_id, user_id, role_id, display_name, status, branch_ids)
  select '00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000008', id, 'X Y', 'invited', null
  from public.roles where tenant_id = '00000000-0000-0000-0000-00000000000a' and key = 'cashier'$q$,
  '42501', 'branch-restricted admin cannot grant all-branch access');
select tst.expect_error($q$insert into public.staff_profiles (tenant_id, user_id, role_id, display_name, status, branch_ids)
  values ('00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000008',
          (select id from public.roles where tenant_id = '00000000-0000-0000-0000-00000000000a' and key = 'cashier'),
          'X Y', 'invited', array['b2000000-0000-0000-0000-000000000002'::uuid])$q$,
  '42501', 'branch-restricted admin cannot grant another branch');
insert into public.staff_profiles (tenant_id, user_id, role_id, display_name, status, branch_ids)
select '00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000008', r.id, 'New Two', 'invited', array[b.id]
  from public.roles r, public.branches b
 where r.tenant_id = '00000000-0000-0000-0000-00000000000a' and r.key = 'cashier'
   and b.tenant_id = r.tenant_id and b.code = 'MAIN';
select tst.expect_error($q$select public.set_staff_pos_pin(
  (select id from public.staff_profiles where user_id = 'a0000000-0000-0000-0000-000000000002'), 'scrypt$16384$8$1$c2FsdA$aGFzaA')$q$,
  '42501', 'cannot set PIN of staff outside own branches');
commit;

\echo '-- PINs, invites (owner)'
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
select public.set_staff_pos_pin((select id from public.staff_profiles where user_id = 'a0000000-0000-0000-0000-000000000002'),
                                'scrypt$16384$8$1$c2FsdA$aGFzaA');
do $$ begin
  perform tst.eq((select count(*) from public.staff_profiles where user_id = 'a0000000-0000-0000-0000-000000000002' and has_pos_pin), 1,
                 'owner sets a PIN; only has_pos_pin is visible');
end $$;
select tst.expect_error($q$select public.set_staff_pos_pin(
  (select id from public.staff_profiles where user_id = 'a0000000-0000-0000-0000-000000000002'), '1234')$q$,
  '23514', 'plaintext PIN rejected by hash format check');
select tst.expect_error($q$insert into public.roles (tenant_id, key, name) values ('00000000-0000-0000-0000-00000000000a', 'barista', 'Barista')$q$,
  '42501', 'custom roles require the advanced_permissions feature');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000002"}', true);
select public.set_own_pos_pin('00000000-0000-0000-0000-00000000000a', 'scrypt$16384$8$1$c2FsdA$b3du');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000007"}', true);
do $$ begin
  perform tst.eq((select count(*) from public.staff_profiles), 1, 'invited user sees only their own membership row');
  perform tst.eq((select count(*) from public.products), 0, 'invited (not yet accepted) user sees no business data');
  perform tst.eq(public.accept_staff_invite('00000000-0000-0000-0000-00000000000a')::int, 1, 'invite accepted');
  perform tst.eq(public.accept_staff_invite('00000000-0000-0000-0000-00000000000b')::int, 0, 'cannot accept another tenant''s invite');
end $$;
commit;
do $$ begin
  perform tst.eq((select count(*) from public.staff_profiles where user_id = 'a0000000-0000-0000-0000-000000000007' and status = 'active' and joined_at is not null), 1,
                 'accepted invite is active');
end $$;

\echo '-- plan limits'
select public.sync_tenant_state('00000000-0000-0000-0000-00000000000a', 'active', 'starter', '{qr_ordering,pos,orders,menu,tables,basic_reports,kitchen_display,inventory,recipes,suppliers,expenses,crm,loyalty,whatsapp,advanced_reports,staff_management,multi_branch}',
                                '{"tables": 1, "branches": 2, "staff": 8, "products": null}');
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
select tst.expect_error($q$insert into public.restaurant_tables (tenant_id, branch_id, label)
  select tenant_id, id, 'T06' from public.branches where tenant_id = '00000000-0000-0000-0000-00000000000a' and code = 'MAIN'$q$,
  'PL001', 'table limit enforced');
select tst.expect_error($q$insert into public.branches (tenant_id, code, name) values ('00000000-0000-0000-0000-00000000000a', 'THIRD', 'Third')$q$,
  'PL001', 'branch limit enforced');
select tst.expect_error($q$insert into public.staff_profiles (tenant_id, user_id, role_id, display_name, status)
  select '00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000009', id, 'New Three', 'invited'
  from public.roles where tenant_id = '00000000-0000-0000-0000-00000000000a' and key = 'kitchen'$q$,
  'PL001', 'staff limit enforced (invited + active count)');
insert into public.products (tenant_id, category_id, name, base_price_minor)
values ('00000000-0000-0000-0000-00000000000a', 'c000000a-0000-0000-0000-000000000001', 'Fries', 9000);
commit;
do $$ begin
  perform tst.eq((select count(*) from public.products where name = 'Fries'), 1, 'null limit = unlimited');
end $$;
select public.sync_tenant_state('00000000-0000-0000-0000-00000000000a', 'active', 'starter', '{qr_ordering,pos,orders,menu,tables,basic_reports,kitchen_display,inventory,recipes,suppliers,expenses,crm,loyalty,whatsapp,advanced_reports,staff_management,multi_branch}', '{}');

\echo '-- atomic helpers'
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000003"}', true);
select public.rotate_table_qr('e000000a-0000-0000-0000-000000000005', 'tok_aaaaaaaaaaaaaaaaaaaaaa');
select public.rotate_table_qr('e000000a-0000-0000-0000-000000000005', 'tok_bbbbbbbbbbbbbbbbbbbbbb');
do $$ begin
  perform tst.eq((select count(*) from public.qr_codes where table_id = 'e000000a-0000-0000-0000-000000000005' and is_active), 1,
                 'rotation leaves exactly one active QR');
  perform tst.eq((select count(*) from public.qr_codes where token = 'tok_aaaaaaaaaaaaaaaaaaaaaa' and not is_active and replaced_by_id is not null), 1,
                 'old QR deactivated and linked to replacement');
end $$;
select tst.expect_error($q$select public.set_business_hours(
  (select id from public.branches where tenant_id = '00000000-0000-0000-0000-00000000000a' and code = 'MAIN'), '[]')$q$,
  '42501', 'cashier cannot change business hours');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000002"}', true);
select tst.expect_error($q$select public.rotate_table_qr('e000000a-0000-0000-0000-000000000005', 'tok_cccccccccccccccccccccc')$q$,
  'P0002', 'kitchen staff cannot rotate QR codes (table not visible)');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
select public.set_business_hours((select id from public.branches where tenant_id = '00000000-0000-0000-0000-00000000000a' and code = 'MAIN'),
  '[{"weekday":0,"is_closed":true},{"weekday":1,"opens_at":"08:00","closes_at":"22:00"},{"weekday":1,"opens_at":"23:00","closes_at":"23:30"}]');
select public.set_business_hours((select id from public.branches where tenant_id = '00000000-0000-0000-0000-00000000000a' and code = 'MAIN'),
  '[{"weekday":0,"is_closed":true},{"weekday":1,"opens_at":"08:00","closes_at":"22:00"}]');
do $$ begin
  perform tst.eq((select count(*) from public.business_hours where tenant_id = '00000000-0000-0000-0000-00000000000a'), 2,
                 'business hours replaced atomically');
end $$;
commit;


-- -----------------------------------------------------------------------------
-- Phase 3: customer QR ordering
-- -----------------------------------------------------------------------------
update public.tenants set status = 'active' where id = '00000000-0000-0000-0000-00000000000a';
update public.products set is_available = true, deleted_at = null where id = 'd000000a-0000-0000-0000-000000000001';
grant usage on schema tst to service_role;
grant execute on all functions in schema tst to service_role;

create function tst.qr_order(p_qty int, p_total_delta int default 0) returns jsonb language sql as $$
  select jsonb_build_object('subtotal_minor', 15000 * p_qty, 'discount_minor', 0, 'tax_minor', 750 * p_qty,
    'tax_inclusive', false, 'service_charge_minor', 0, 'round_off_minor', 0,
    'total_minor', 15750 * p_qty + p_total_delta, 'customer_name', 'Priya', 'customer_phone', '+919876543210')
$$;
create function tst.qr_items(p_qty int, p_product uuid default 'd000000a-0000-0000-0000-000000000001') returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('product_id', p_product, 'product_name', 'Classic Chicken Burger',
    'unit_price_minor', 15000, 'quantity', p_qty, 'addons_total_minor', 0, 'line_subtotal_minor', 15000 * p_qty,
    'tax_rate_bps', 500, 'tax_minor', 750 * p_qty, 'line_total_minor', 15750 * p_qty, 'notes', 'less spicy', 'addons', '[]'::jsonb))
$$;
grant execute on all functions in schema tst to service_role, authenticated, anon;

begin;
set local role service_role;
do $$
declare r jsonb; r2 jsonb;
begin
  r := public.create_qr_order('00000000-0000-0000-0000-00000000000a', 'tok_bbbbbbbbbbbbbbbbbbbbbb', 'qr-test-key-0000000000001',
                              tst.qr_order(2), tst.qr_items(2), '{"whatsapp_transactional": true, "evidence": {"wording": "test"}}');
  perform tst.eq((r->>'created')::boolean::int, 1, 'QR order created');
  perform tst.eq((select count(*) from public.orders where id = (r->>'order_id')::uuid
                   and status = 'pending_payment' and payment_status = 'unpaid' and source = 'qr' and order_type = 'dine_in'), 1,
                 'QR order waits for staff, unpaid, dine-in');
  perform tst.eq((select count(*) from public.order_items where order_id = (r->>'order_id')::uuid), 1, 'QR order items written');
  perform tst.eq((select count(*) from public.table_sessions where table_id = 'e000000a-0000-0000-0000-000000000005' and status = 'open'), 1,
                 'table session opened');
  perform tst.eq((select count(*) from public.restaurant_tables where id = 'e000000a-0000-0000-0000-000000000005' and status = 'occupied'), 1,
                 'table marked occupied');
  perform tst.eq((select count(*) from public.customers where tenant_id = '00000000-0000-0000-0000-00000000000a' and phone = '+919876543210'), 1,
                 'customer captured by phone');
  perform tst.eq((select count(*) from public.customer_consents where tenant_id = '00000000-0000-0000-0000-00000000000a' and purpose = 'transactional' and granted), 1,
                 'ticked consent recorded');
  perform tst.eq((select count(*) from public.customer_consents where tenant_id = '00000000-0000-0000-0000-00000000000a' and purpose = 'marketing'), 0,
                 'unticked consent not recorded');

  r2 := public.create_qr_order('00000000-0000-0000-0000-00000000000a', 'tok_bbbbbbbbbbbbbbbbbbbbbb', 'qr-test-key-0000000000001',
                               tst.qr_order(5), tst.qr_items(5));
  perform tst.eq((r2->>'created')::boolean::int, 0, 'replayed checkout does not create a second order');
  perform tst.eq(((r2->>'order_id') = (r->>'order_id'))::int, 1, 'replay returns the original order');

  r2 := public.create_qr_order('00000000-0000-0000-0000-00000000000a', 'tok_bbbbbbbbbbbbbbbbbbbbbb', 'qr-test-key-0000000000002',
                               tst.qr_order(1), tst.qr_items(1));
  perform tst.eq((select count(distinct table_session_id) from public.orders where id in ((r->>'order_id')::uuid, (r2->>'order_id')::uuid)), 1,
                 'second order at the same table joins the open session');
end $$;
select tst.expect_error($q$select public.create_qr_order('00000000-0000-0000-0000-00000000000a', 'tok_aaaaaaaaaaaaaaaaaaaaaa',
  'qr-test-key-0000000000003', tst.qr_order(1), tst.qr_items(1))$q$, 'P0001', 'rotated (old) QR token cannot order');
select tst.expect_error($q$select public.create_qr_order('00000000-0000-0000-0000-00000000000b', 'tok_bbbbbbbbbbbbbbbbbbbbbb',
  'qr-test-key-0000000000004', tst.qr_order(1), tst.qr_items(1))$q$, 'P0001', 'QR token of another tenant is not accepted');
select tst.expect_error($q$select public.create_qr_order('00000000-0000-0000-0000-00000000000a', 'tok_bbbbbbbbbbbbbbbbbbbbbb',
  'qr-test-key-0000000000005', tst.qr_order(1, 100), tst.qr_items(1))$q$, '23514', 'inconsistent order total rejected');
select tst.expect_error($q$select public.create_qr_order('00000000-0000-0000-0000-00000000000a', 'tok_bbbbbbbbbbbbbbbbbbbbbb',
  'qr-test-key-0000000000006', tst.qr_order(2), tst.qr_items(1))$q$, '23514', 'order subtotal must equal its lines');
select tst.expect_error($q$select public.create_qr_order('00000000-0000-0000-0000-00000000000a', 'tok_bbbbbbbbbbbbbbbbbbbbbb',
  'qr-test-key-0000000000007', tst.qr_order(1), tst.qr_items(1, 'd000000b-0000-0000-0000-000000000001'))$q$, 'P0001',
  'product of another tenant cannot be ordered');
select tst.expect_error($q$select public.create_qr_order('00000000-0000-0000-0000-00000000000a', 'tok_bbbbbbbbbbbbbbbbbbbbbb',
  'short', tst.qr_order(1), tst.qr_items(1))$q$, '23514', 'weak idempotency key rejected');
commit;

do $$ begin
  perform tst.eq((select count(*) from public.kitchen_tickets k join public.orders o on o.id = k.order_id
                   where o.idempotency_key like 'qr-test-key-%'), 0, 'unconfirmed QR orders never reach the kitchen');
end $$;

begin;
set local role anon;
select tst.expect_error($q$select public.create_qr_order('00000000-0000-0000-0000-00000000000a', 'tok_bbbbbbbbbbbbbbbbbbbbbb',
  'qr-test-key-0000000000008', tst.qr_order(1), tst.qr_items(1))$q$, '42501', 'anon cannot call create_qr_order directly');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
select tst.expect_error($q$select public.create_qr_order('00000000-0000-0000-0000-00000000000a', 'tok_bbbbbbbbbbbbbbbbbbbbbb',
  'qr-test-key-0000000000009', tst.qr_order(1), tst.qr_items(1))$q$, '42501', 'staff cannot call create_qr_order directly');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000002"}', true);
select tst.expect_error($q$select public.confirm_unpaid_order((select id from public.orders where idempotency_key = 'qr-test-key-0000000000001'))$q$,
  'P0002', 'kitchen staff cannot see or confirm unpaid orders');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000003"}', true);
select public.confirm_unpaid_order((select id from public.orders where idempotency_key = 'qr-test-key-0000000000001'));
select tst.expect_error($q$select public.confirm_unpaid_order((select id from public.orders where idempotency_key = 'qr-test-key-0000000000001'))$q$,
  '23514', 'an order cannot be confirmed twice');
select tst.expect_error($q$select public.close_table_session('e000000a-0000-0000-0000-000000000005')$q$,
  'P0001', 'table with open orders cannot be cleared');
commit;

do $$ begin
  perform tst.eq((select count(*) from public.orders where idempotency_key = 'qr-test-key-0000000000001'
                   and status = 'confirmed' and payment_status = 'unpaid'), 1, 'cashier confirms a pay-later order; it stays unpaid');
  perform tst.eq((select count(*) from public.kitchen_tickets k join public.orders o on o.id = k.order_id
                   where o.idempotency_key = 'qr-test-key-0000000000001'), 1, 'confirmed QR order reaches the kitchen');
  perform tst.eq((select count(*) from public.audit_logs where action = 'order.confirm_unpaid'), 1, 'pay-later confirmation audited');
end $$;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000004"}', true);
select public.transition_order(id, 'cancelled', 'test cleanup') from public.orders
 where idempotency_key in ('qr-test-key-0000000000001', 'qr-test-key-0000000000002');
select public.close_table_session('e000000a-0000-0000-0000-000000000005');
commit;
do $$ begin
  perform tst.eq((select count(*) from public.table_sessions where table_id = 'e000000a-0000-0000-0000-000000000005' and status = 'open'), 0,
                 'manager clears the table once its orders are finished');
  perform tst.eq((select count(*) from public.restaurant_tables where id = 'e000000a-0000-0000-0000-000000000005' and status = 'available'), 1,
                 'cleared table is available again');
end $$;

update public.branch_settings set cash_orders_require_staff = false where tenant_id = '00000000-0000-0000-0000-00000000000a';
begin;
set local role service_role;
do $$ declare r jsonb; begin
  r := public.create_qr_order('00000000-0000-0000-0000-00000000000a', 'tok_bbbbbbbbbbbbbbbbbbbbbb', 'qr-test-key-0000000000010',
                              tst.qr_order(1), tst.qr_items(1));
  perform tst.eq((select count(*) from public.orders where id = (r->>'order_id')::uuid and status = 'confirmed' and payment_status = 'unpaid'), 1,
                 'branch without staff check sends unpaid QR orders straight through');
end $$;
commit;
update public.branch_settings set cash_orders_require_staff = true, accepts_qr_orders = false where tenant_id = '00000000-0000-0000-0000-00000000000a';
begin;
set local role service_role;
select tst.expect_error($q$select public.create_qr_order('00000000-0000-0000-0000-00000000000a', 'tok_bbbbbbbbbbbbbbbbbbbbbb',
  'qr-test-key-0000000000011', tst.qr_order(1), tst.qr_items(1))$q$, 'P0001', 'branch with QR ordering off refuses orders');
commit;
update public.branch_settings set accepts_qr_orders = true where tenant_id = '00000000-0000-0000-0000-00000000000a';


-- -----------------------------------------------------------------------------
-- Phase 4: direct UPI claims and staff-recorded payments
-- -----------------------------------------------------------------------------
update public.branch_settings set cash_orders_require_staff = true where tenant_id = '00000000-0000-0000-0000-00000000000a';

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000003"}', true);
select tst.expect_error($q$insert into public.payment_settings (tenant_id, upi_enabled, upi_vpa, upi_payee_name)
  values ('00000000-0000-0000-0000-00000000000a', true, 'cafe@okaxis', 'Cafe A')$q$, '42501', 'cashier cannot change the UPI ID');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
select tst.expect_error($q$insert into public.payment_settings (tenant_id, upi_enabled, upi_vpa, upi_payee_name)
  values ('00000000-0000-0000-0000-00000000000a', true, 'not-a-vpa', 'Cafe A')$q$, '23514', 'malformed UPI ID rejected');
select tst.expect_error($q$insert into public.payment_settings (tenant_id, upi_enabled)
  values ('00000000-0000-0000-0000-00000000000a', true)$q$, '23514', 'UPI cannot be enabled without an ID and payee name');
insert into public.payment_settings (tenant_id, upi_enabled, upi_vpa, upi_payee_name)
values ('00000000-0000-0000-0000-00000000000a', false, 'cafe-a@okaxis', 'Cafe A');
commit;
do $$ begin
  perform tst.eq((select count(*) from public.audit_logs where entity_type = 'payment_settings'), 1, 'payment settings changes are audited');
end $$;

-- an unpaid QR order to pay for
begin;
set local role service_role;
select public.create_qr_order('00000000-0000-0000-0000-00000000000a', 'tok_bbbbbbbbbbbbbbbbbbbbbb', 'pay-test-key-000000000001',
                              tst.qr_order(1), tst.qr_items(1));
select tst.expect_error($q$select public.claim_upi_payment('00000000-0000-0000-0000-00000000000a',
  (select id from public.orders where idempotency_key = 'pay-test-key-000000000001'), 'pay-test-key-000000000001', null)$q$,
  'P0001', 'UPI claims refused while UPI is switched off');
commit;
update public.payment_settings set upi_enabled = true where tenant_id = '00000000-0000-0000-0000-00000000000a';

begin;
set local role service_role;
select tst.expect_error($q$select public.claim_upi_payment('00000000-0000-0000-0000-00000000000a',
  (select id from public.orders where idempotency_key = 'pay-test-key-000000000001'), 'wrong-key-0000000000000000', null)$q$,
  'P0002', 'UPI claim needs the order''s secret key');
select public.claim_upi_payment('00000000-0000-0000-0000-00000000000a',
  (select id from public.orders where idempotency_key = 'pay-test-key-000000000001'), 'pay-test-key-000000000001', '412345678901');
select public.claim_upi_payment('00000000-0000-0000-0000-00000000000a',
  (select id from public.orders where idempotency_key = 'pay-test-key-000000000001'), 'pay-test-key-000000000001', null);
do $$ begin
  perform tst.eq((select count(*) from public.payments p join public.orders o on o.id = p.order_id
                   where o.idempotency_key = 'pay-test-key-000000000001'), 1, 'repeated "I have paid" keeps one claim');
  perform tst.eq((select count(*) from public.orders where idempotency_key = 'pay-test-key-000000000001'
                   and payment_status = 'pending' and status = 'pending_payment'), 1, 'a claim is not a payment: order stays unconfirmed');
  perform tst.eq((select count(*) from public.payments p join public.orders o on o.id = p.order_id
                   where o.idempotency_key = 'pay-test-key-000000000001' and p.status = 'created' and p.customer_reference = '412345678901'), 1,
                 'claim keeps the customer''s UPI reference');
end $$;
-- even the server cannot mark a direct UPI payment captured without a manual verification
select tst.expect_error($q$update public.payments set status = 'captured', verified_at = now(), verification_source = 'signature'
  where provider = 'upi_direct' and status = 'created'$q$, '23514', 'direct UPI payment cannot be auto-captured');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000002"}', true);
select tst.expect_error($q$select public.record_order_payment((select id from public.orders where idempotency_key = 'pay-test-key-000000000001'), 'upi')$q$,
  'P0002', 'kitchen staff cannot record payments');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000003"}', true);
select tst.expect_error($q$select public.record_order_payment((select id from public.orders where idempotency_key = 'pay-test-key-000000000001'), 'wallet')$q$,
  '23514', 'only cash, UPI or card can be recorded by staff');
select public.record_order_payment((select id from public.orders where idempotency_key = 'pay-test-key-000000000001'), 'upi');
select tst.expect_error($q$select public.record_order_payment((select id from public.orders where idempotency_key = 'pay-test-key-000000000001'), 'cash')$q$,
  '23514', 'a paid order cannot be paid twice');
commit;
do $$ begin
  perform tst.eq((select count(*) from public.orders where idempotency_key = 'pay-test-key-000000000001'
                   and payment_status = 'paid' and status = 'confirmed'), 1, 'cashier confirms the UPI payment; order paid and confirmed');
  perform tst.eq((select count(*) from public.payments p join public.orders o on o.id = p.order_id
                   where o.idempotency_key = 'pay-test-key-000000000001' and p.status = 'captured'
                     and p.verification_source = 'manual' and p.amount_minor = o.total_minor), 1, 'claim captured for the order total');
  perform tst.eq((select count(*) from public.kitchen_tickets k join public.orders o on o.id = k.order_id
                   where o.idempotency_key = 'pay-test-key-000000000001'), 1, 'paid order reaches the kitchen');
  perform tst.eq((select count(*) from public.audit_logs where action = 'order.payment_recorded'), 1, 'payment recording audited');
end $$;

-- rejected claim, then paid in cash
begin;
set local role service_role;
select public.create_qr_order('00000000-0000-0000-0000-00000000000a', 'tok_bbbbbbbbbbbbbbbbbbbbbb', 'pay-test-key-000000000002',
                              tst.qr_order(1), tst.qr_items(1));
select public.claim_upi_payment('00000000-0000-0000-0000-00000000000a',
  (select id from public.orders where idempotency_key = 'pay-test-key-000000000002'), 'pay-test-key-000000000002', null);
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000003"}', true);
select tst.expect_error($q$select public.reject_upi_claim((select id from public.orders where idempotency_key = 'pay-test-key-000000000002'), ' ')$q$,
  '23514', 'rejecting a claim needs a reason');
select public.reject_upi_claim((select id from public.orders where idempotency_key = 'pay-test-key-000000000002'), 'Not in our account');
select public.record_order_payment((select id from public.orders where idempotency_key = 'pay-test-key-000000000002'), 'cash');
commit;
do $$ begin
  perform tst.eq((select count(*) from public.payments p join public.orders o on o.id = p.order_id
                   where o.idempotency_key = 'pay-test-key-000000000002' and p.status = 'failed' and p.failure_code = 'not_received'), 1,
                 'rejected UPI claim kept as failed');
  perform tst.eq((select count(*) from public.payments p join public.orders o on o.id = p.order_id
                   where o.idempotency_key = 'pay-test-key-000000000002' and p.status = 'captured' and p.method = 'cash'), 1,
                 'cash payment recorded after a rejected claim');
end $$;

-- open claim blocks "pay later"; after a rejected claim the order can be confirmed to pay at the counter
begin;
set local role service_role;
select public.create_qr_order('00000000-0000-0000-0000-00000000000a', 'tok_bbbbbbbbbbbbbbbbbbbbbb', 'pay-test-key-000000000003',
                              tst.qr_order(1), tst.qr_items(1));
select public.claim_upi_payment('00000000-0000-0000-0000-00000000000a',
  (select id from public.orders where idempotency_key = 'pay-test-key-000000000003'), 'pay-test-key-000000000003', 'AB12CD34EF');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
select tst.expect_error($q$select public.confirm_unpaid_order((select id from public.orders where idempotency_key = 'pay-test-key-000000000003'))$q$,
  '23514', 'an open UPI claim must be checked before pay-later confirmation');
select public.reject_upi_claim((select id from public.orders where idempotency_key = 'pay-test-key-000000000003'), 'Not in our account');
select public.confirm_unpaid_order((select id from public.orders where idempotency_key = 'pay-test-key-000000000003'));
commit;
do $$ begin
  perform tst.eq((select count(*) from public.orders where idempotency_key = 'pay-test-key-000000000003'
                   and status = 'confirmed' and payment_status = 'failed'), 1, 'rejected-claim order can be confirmed to pay later');
end $$;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
select tst.expect_error($q$insert into public.payments (tenant_id, branch_id, order_id, method, amount_minor, status, idempotency_key)
  select tenant_id, branch_id, id, 'cash', 1, 'created', 'direct-insert' from public.orders limit 1$q$, '42501',
  'even owners cannot write payments directly');
commit;


-- -----------------------------------------------------------------------------
-- Phase 5: POS billing and day close
-- -----------------------------------------------------------------------------
create function tst.main_branch() returns uuid language sql as $$
  select id from public.branches where tenant_id = '00000000-0000-0000-0000-00000000000a' and code = 'MAIN'
$$;
grant execute on function tst.main_branch() to service_role, authenticated;
create function tst.pos_order(p_qty int, p_type text default 'takeaway', p_table uuid default null) returns jsonb language sql as $$
  select tst.qr_order(p_qty) || jsonb_build_object('order_type', p_type, 'table_id', p_table, 'customer_name', 'Walk-in', 'customer_phone', null)
$$;
grant execute on function tst.pos_order(int, text, uuid) to service_role;

begin;
set local role service_role;
-- kitchen staff have no pos.use
select tst.expect_error($q$select public.create_pos_order('00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000002',
  tst.main_branch(), 'pos-test-key-00000000000k', tst.pos_order(1), tst.qr_items(1))$q$, '42501', 'kitchen staff cannot bill at the POS');
-- an owner of another tenant is nobody here
select tst.expect_error($q$select public.create_pos_order('00000000-0000-0000-0000-00000000000a', 'b0000000-0000-0000-0000-000000000001',
  tst.main_branch(), 'pos-test-key-00000000000x', tst.pos_order(1), tst.qr_items(1))$q$, '42501', 'another tenant''s owner cannot bill here');
select tst.expect_error($q$select public.create_pos_order('00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000003',
  tst.main_branch(), 'pos-test-key-00000000000y', tst.pos_order(1), tst.qr_items(1),
  '[{"method":"cash","amount_minor":10000}]')$q$, '23514', 'payments must cover the bill exactly');
select tst.expect_error($q$select public.create_pos_order('00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000003',
  tst.main_branch(), 'pos-test-key-00000000000z', tst.pos_order(1), tst.qr_items(1),
  '[{"method":"wallet","amount_minor":15750}]')$q$, '23514', 'POS takes cash, UPI or card only');
select tst.expect_error($q$select public.create_pos_order('00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000003',
  tst.main_branch(), 'pos-test-key-00000000000w', tst.pos_order(1, 'takeaway', 'e000000a-0000-0000-0000-000000000005'), tst.qr_items(1))$q$,
  '23514', 'only dine-in orders take a table');
select public.create_pos_order('00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000003',
  tst.main_branch(), 'pos-test-key-000000000001', tst.pos_order(2), tst.qr_items(2),
  '[{"method":"cash","amount_minor":20000},{"method":"upi","amount_minor":11500}]');
select public.create_pos_order('00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000003',
  tst.main_branch(), 'pos-test-key-000000000001', tst.pos_order(2), tst.qr_items(2),
  '[{"method":"cash","amount_minor":20000},{"method":"upi","amount_minor":11500}]');
select public.create_pos_order('00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000003',
  tst.main_branch(), 'pos-test-key-000000000002', tst.pos_order(1, 'dine_in', 'e000000a-0000-0000-0000-000000000005'), tst.qr_items(1));
commit;

do $$ begin
  perform tst.eq((select count(*) from public.orders where idempotency_key = 'pos-test-key-000000000001'), 1, 'POS retry with the same key creates one order');
  perform tst.eq((select count(*) from public.orders where idempotency_key = 'pos-test-key-000000000001' and source = 'pos'
                   and status = 'confirmed' and payment_status = 'paid' and created_by = 'a0000000-0000-0000-0000-000000000003'), 1,
                 'paid POS order is confirmed, paid and attributed to the cashier');
  perform tst.eq((select count(*) from public.payments p join public.orders o on o.id = p.order_id
                   where o.idempotency_key = 'pos-test-key-000000000001' and p.status = 'captured' and p.verification_source = 'manual'), 2,
                 'split payment stored as two captured payments');
  perform tst.eq((select count(*) from public.kitchen_tickets k join public.orders o on o.id = k.order_id
                   where o.idempotency_key in ('pos-test-key-000000000001', 'pos-test-key-000000000002')), 2, 'POS orders reach the kitchen');
  perform tst.eq((select count(*) from public.orders o join public.table_sessions s on s.id = o.table_session_id
                   where o.idempotency_key = 'pos-test-key-000000000002' and o.payment_status = 'unpaid' and s.status = 'open'), 1,
                 'pay-later dine-in POS order joins the table session');
  perform tst.eq((select count(*) from public.audit_logs where action = 'order.pos_created'), 2, 'POS orders audited');
end $$;

-- direct calls from a cashier's own session are refused (prices must come from the server)
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000003"}', true);
select tst.expect_error($q$select public.create_pos_order('00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000003',
  tst.main_branch(), 'pos-test-key-00000000000v', tst.pos_order(1), tst.qr_items(1))$q$, '42501', 'cashiers cannot call the POS function directly');
-- day close: cashier has no pos.close_day
select tst.expect_error($q$select public.close_business_day(tst.main_branch(), current_date, 0, 0)$q$, '42501', 'cashier cannot close the day');
select tst.expect_error($q$select public.preview_business_day(tst.main_branch(), current_date)$q$, '42501', 'cashier cannot preview the day close');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000004"}', true);
select tst.expect_error($q$select public.close_business_day(tst.main_branch(), current_date + 2, 0, 0)$q$, '23514', 'a future day cannot be closed');
select public.close_business_day(tst.main_branch(), (select business_date from public.orders where idempotency_key = 'pos-test-key-000000000001'),
                                 50000, 70000, 'test close');
select tst.expect_error($q$select public.close_business_day(tst.main_branch(), (select business_date from public.orders where idempotency_key = 'pos-test-key-000000000001'), 0, 0)$q$,
  '23505', 'a day can be closed only once');
select tst.expect_error($q$update public.day_closings set counted_cash_minor = 1$q$, '42501', 'day closings cannot be edited');
commit;

do $$
declare d public.day_closings; v_cash bigint;
begin
  select * into d from public.day_closings where notes = 'test close';
  select coalesce(sum(p.amount_minor), 0) into v_cash from public.payments p join public.orders o on o.id = p.order_id
   where o.branch_id = d.branch_id and o.business_date = d.business_date and p.method = 'cash' and p.status = 'captured';
  perform tst.eq(d.expected_cash_minor, 50000 + v_cash, 'expected cash = opening float + cash taken');
  perform tst.eq(d.difference_minor, 70000 - (50000 + v_cash), 'difference = counted - expected');
  perform tst.eq(case when (d.payments->>'upi')::bigint >= 11500 then 1 else 0 end, 1, 'UPI takings included in the day close');
  perform tst.eq(case when d.open_orders_count >= 1 then 1 else 0 end, 1, 'open orders are counted in the close');
  perform tst.eq((select count(*) from public.audit_logs where action = 'day.closed'), 1, 'day close audited');
  perform tst.eq((select count(*) from public.role_permissions rp join public.roles r on r.id = rp.role_id
                   where r.tenant_id = '00000000-0000-0000-0000-00000000000a' and rp.permission_key = 'pos.close_day'
                     and r.key in ('admin', 'manager')), 2, 'pos.close_day granted to admin and manager');
end $$;

-- -----------------------------------------------------------------------------
-- Phase 6: WhatsApp order updates
-- -----------------------------------------------------------------------------
create function tst.eq(p_actual text, p_expected text, p_label text) returns void language plpgsql as $$
begin
  if p_actual is distinct from p_expected then
    raise exception 'FAIL  %: expected % got %', p_label, p_expected, p_actual;
  end if;
  raise warning 'PASS  %', p_label;
end $$;
-- cashier cannot configure WhatsApp; owner can; another tenant cannot see it
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000003"}', true);
select tst.expect_error($q$insert into public.whatsapp_settings (tenant_id, mode) values ('00000000-0000-0000-0000-00000000000a', 'click_to_chat')$q$,
  '42501', 'cashier cannot configure WhatsApp');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
select tst.expect_error($q$insert into public.whatsapp_settings (tenant_id, mode) values ('00000000-0000-0000-0000-00000000000a', 'gateway')$q$,
  '23514', 'gateway mode needs a URL and an instance');
insert into public.whatsapp_settings (tenant_id, mode, gateway_url, instance_name)
values ('00000000-0000-0000-0000-00000000000a', 'gateway', 'https://wa.example.test', 'cafe-a');
select tst.expect_error($q$update public.whatsapp_settings set connection_state = 'open'$q$, '42501', 'staff cannot fake the connection state');
select tst.expect_error($q$select * from private.integration_secrets$q$, '42501', 'staff cannot read integration secrets');
select tst.expect_error($q$select public.get_integration_secret('00000000-0000-0000-0000-00000000000a', 'whatsapp.gateway_api_key')$q$,
  '42501', 'staff cannot call the secret reader');
select tst.expect_error($q$select public.claim_due_notifications(10)$q$, '42501', 'staff cannot claim notifications');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"b0000000-0000-0000-0000-000000000001"}', true);
do $$ begin
  perform tst.eq((select count(*) from public.whatsapp_settings), 0, 'another tenant cannot read WhatsApp settings');
end $$;
commit;

begin;
set local role service_role;
select public.put_integration_secret('00000000-0000-0000-0000-00000000000a', 'whatsapp.gateway_api_key', 'v1:ciphertext', 1, '1234');
select public.put_integration_secret('00000000-0000-0000-0000-00000000000a', 'whatsapp.gateway_api_key', 'v1:ciphertext2', 1, '5678');
-- POS bill where the customer agreed to updates, and one where they did not
select public.create_pos_order_v2('00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000003',
  tst.main_branch(), 'pos-test-key-0000000000w1',
  tst.pos_order(1) || '{"customer_phone":"+919800000001","customer_name":"Asha","whatsapp_consent":true}', tst.qr_items(1));
select public.create_pos_order_v2('00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000003',
  tst.main_branch(), 'pos-test-key-0000000000w2',
  tst.pos_order(1) || '{"customer_phone":"+919800000002","customer_name":"Ravi","whatsapp_consent":false}', tst.qr_items(1));
commit;

do $$
declare v_yes uuid; v_no uuid; v_walk uuid; r public.notification_logs; v_status text;
begin
  select id into v_yes from public.orders where idempotency_key = 'pos-test-key-0000000000w1';
  select id into v_no from public.orders where idempotency_key = 'pos-test-key-0000000000w2';
  select id into v_walk from public.orders where idempotency_key = 'pos-test-key-000000000001';
  perform tst.eq((select count(*) from private.integration_secrets where tenant_id = '00000000-0000-0000-0000-00000000000a'), 1,
                 'saving a secret again replaces it');
  perform tst.eq((select count(*) from public.audit_logs where action = 'integration.secret_saved' and after_data::text not like '%ciphertext%'), 2,
                 'secret changes audited without the value');
  perform tst.eq((select count(*) from public.customer_consents c join public.orders o on o.customer_id = c.customer_id
                   where o.id = v_yes and c.channel = 'whatsapp' and c.purpose = 'transactional' and c.granted and c.source = 'pos'), 1,
                 'POS records the customer''s WhatsApp consent');
  perform tst.eq((select count(*) from public.customer_consents c join public.orders o on o.customer_id = c.customer_id where o.id = v_no), 0,
                 'no consent row when the customer did not agree');

  perform tst.eq(public.queue_order_notification('00000000-0000-0000-0000-00000000000a', v_yes, 'order_ready'), 'queued', 'consented order is queued');
  perform tst.eq(public.queue_order_notification('00000000-0000-0000-0000-00000000000a', v_yes, 'order_ready'), 'queued', 'queueing twice is harmless');
  perform tst.eq((select count(*) from public.notification_logs where order_id = v_yes), 1, 'one message per order event');
  perform tst.eq(public.queue_order_notification('00000000-0000-0000-0000-00000000000a', v_no, 'order_ready'), 'skipped', 'no consent: skipped');
  perform tst.eq((select skip_reason from public.notification_logs where order_id = v_no), 'no_consent', 'skip reason recorded');
  perform tst.eq(public.queue_order_notification('00000000-0000-0000-0000-00000000000a', v_walk, 'order_ready'), 'skipped', 'no phone: skipped');
  perform tst.eq(public.queue_order_notification('00000000-0000-0000-0000-00000000000a', v_yes, 'marketing'), 'ignored', 'marketing never queued');
  perform tst.eq(public.queue_order_notification('00000000-0000-0000-0000-00000000000a', v_yes, 'order_cancelled', now() - interval '3 hours'),
                 'ignored', 'old order changes are never sent late');
  update public.whatsapp_settings set events = events || '{"order_cancelled": false}' where tenant_id = '00000000-0000-0000-0000-00000000000a';
  perform tst.eq(public.queue_order_notification('00000000-0000-0000-0000-00000000000a', v_yes, 'order_cancelled'), 'skipped', 'disabled event skipped');

  select * into r from public.claim_due_notifications(10);
  perform tst.eq(r.order_id::text, v_yes::text, 'worker claims the queued message only');
  perform tst.eq((select count(*) from public.claim_due_notifications(10)), 0, 'a claimed message is not claimed twice');
  perform public.finish_notification(r.id, false, null, 'gateway timeout');
  perform tst.eq((select status from public.notification_logs where id = r.id), 'failed', 'failure recorded');
  update public.notification_logs set next_attempt_at = now() where id = r.id;
  perform tst.eq((select count(*) from public.claim_due_notifications(10)), 1, 'failed message is retried');
  perform public.finish_notification(r.id, true, 'MSG-1');
  perform tst.eq((select status || ':' || provider_message_id from public.notification_logs where id = r.id), 'sent:MSG-1', 'sent with provider id');
  update public.notification_logs set next_attempt_at = now() - interval '1 hour';
  perform tst.eq((select count(*) from public.claim_due_notifications(10)), 0, 'sent and skipped messages are never resent');

  -- a number that is not on WhatsApp is not retried
  perform public.queue_order_notification('00000000-0000-0000-0000-00000000000a', v_yes, 'order_confirmed');
  select * into r from public.claim_due_notifications(10);
  perform public.finish_notification(r.id, false, null, 'not on WhatsApp', false);
  update public.notification_logs set next_attempt_at = now() - interval '1 hour' where id = r.id;
  perform tst.eq((select count(*) from public.claim_due_notifications(10)), 0, 'permanent failures are not retried');

  -- turning automatic sending off stops new messages
  update public.whatsapp_settings set mode = 'click_to_chat' where tenant_id = '00000000-0000-0000-0000-00000000000a';
  perform tst.eq(public.queue_order_notification('00000000-0000-0000-0000-00000000000a', v_no, 'order_confirmed'), 'ignored', 'click-to-chat mode sends nothing');

  perform public.set_whatsapp_connection('00000000-0000-0000-0000-00000000000a', 'open');
  perform tst.eq((select connection_state from public.whatsapp_settings where tenant_id = '00000000-0000-0000-0000-00000000000a'), 'open', 'server records connection state');
  perform tst.eq((select count(*) from public.audit_logs where entity_type = 'whatsapp_settings' and after_data->>'connection_state' = 'open'
                   and before_data->>'connection_state' <> 'open'), 0, 'connection checks are not audited');
  perform tst.eq(case when (select count(*) from public.audit_logs where entity_type = 'whatsapp_settings') >= 2 then 1 else 0 end, 1,
                 'WhatsApp configuration changes audited');
end $$;

-- outbox completion
do $$
declare v_id bigint;
begin
  insert into public.outbox_events (tenant_id, topic, payload) values ('00000000-0000-0000-0000-00000000000a', 'test.topic', '{}') returning id into v_id;
  perform public.complete_outbox_event(v_id, false, 'boom');
  perform tst.eq((select status from public.outbox_events where id = v_id), 'failed', 'outbox failure recorded');
  perform public.complete_outbox_event(v_id, true);
  perform tst.eq((select status from public.outbox_events where id = v_id), 'done', 'outbox event completed');
end $$;

-- -----------------------------------------------------------------------------
-- Phase 7: offers, coupons, loyalty points
-- -----------------------------------------------------------------------------
create function tst.expect_hint(p_sql text, p_hint text, p_label text) returns void language plpgsql as $$
declare v_hint text;
begin
  begin
    execute p_sql;
  exception when others then
    get stacked diagnostics v_hint = pg_exception_hint;
    if v_hint = p_hint then raise warning 'PASS  %', p_label; return; end if;
    raise exception 'FAIL  %: expected hint % but got % / % (%)', p_label, p_hint, v_hint, sqlstate, sqlerrm;
  end;
  raise exception 'FAIL  %: expected hint % but statement succeeded', p_label, p_hint;
end $$;
-- A one-line POS bill of p_qty burgers (₹150, 5% tax) with p_discount off.
create function tst.promo_order(p_qty int, p_discount bigint, p_phone text) returns jsonb language sql as $$
  select jsonb_build_object('subtotal_minor', 15000 * p_qty, 'discount_minor', p_discount,
    'tax_minor', ((15000 * p_qty - p_discount) * 500 + 5000) / 10000, 'tax_inclusive', false, 'service_charge_minor', 0,
    'round_off_minor', 0, 'total_minor', (15000 * p_qty - p_discount) + ((15000 * p_qty - p_discount) * 500 + 5000) / 10000,
    'order_type', 'takeaway', 'table_id', null, 'customer_name', 'Loyal', 'customer_phone', p_phone)
$$;
create function tst.promo_items(p_qty int, p_discount bigint) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('product_id', 'd000000a-0000-0000-0000-000000000001', 'product_name', 'Classic Chicken Burger',
    'unit_price_minor', 15000, 'quantity', p_qty, 'addons_total_minor', 0, 'line_subtotal_minor', 15000 * p_qty, 'discount_minor', p_discount,
    'tax_rate_bps', 500, 'tax_minor', ((15000 * p_qty - p_discount) * 500 + 5000) / 10000,
    'line_total_minor', (15000 * p_qty - p_discount) + ((15000 * p_qty - p_discount) * 500 + 5000) / 10000, 'addons', '[]'::jsonb))
$$;
create function tst.coupon(p_code text) returns uuid language sql as $$
  select id from public.coupons where tenant_id = '00000000-0000-0000-0000-00000000000a' and code = p_code::citext
$$;
create function tst.pos_promo(p_key text, p_qty int, p_discount bigint, p_phone text, p_coupon text, p_points int, p_pay boolean default false)
returns jsonb language sql as $$
  select public.create_pos_order_v2('00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000003', tst.main_branch(),
    p_key, tst.promo_order(p_qty, p_discount, p_phone), tst.promo_items(p_qty, p_discount),
    case when p_pay then jsonb_build_array(jsonb_build_object('method', 'cash',
      'amount_minor', (tst.promo_order(p_qty, p_discount, p_phone)->>'total_minor')::bigint)) else '[]'::jsonb end,
    case when p_coupon is null then null else tst.coupon(p_coupon) end, p_points)
$$;
create function tst.points(p_phone text) returns integer language sql as $$
  select coalesce((select a.points_balance from public.loyalty_accounts a join public.customers c on c.id = a.customer_id
                    where c.tenant_id = '00000000-0000-0000-0000-00000000000a' and c.phone = p_phone), 0)
$$;
grant execute on all functions in schema tst to service_role, authenticated, anon;

update public.loyalty_settings set is_enabled = true, points_per_100_minor = 0.05, point_value_minor = 100,
       min_redeem_points = 10, max_redeem_pct_bps = 5000
 where tenant_id = '00000000-0000-0000-0000-00000000000a';
insert into public.coupons (tenant_id, code, name, kind, value, max_discount_minor, min_order_minor, usage_limit_total,
                            auto_apply, channels, first_order_only, valid_days)
values ('00000000-0000-0000-0000-00000000000a', 'SAVE10', '10% off', 'percent', 1000, 2000, 20000, null, false, '{qr,pos}', false, null),
       ('00000000-0000-0000-0000-00000000000a', 'FLAT50', '₹50 off', 'flat', 5000, null, 0, 1, false, '{qr,pos}', false, null),
       ('00000000-0000-0000-0000-00000000000a', 'AUTO-WELCOME', 'Welcome ₹30', 'flat', 3000, null, 0, null, true, '{pos}', true, null),
       ('00000000-0000-0000-0000-00000000000a', 'AUTO-HAPPY', 'Happy hour', 'percent', 500, null, 0, null, true, '{qr,pos}', false,
        array[((extract(dow from now() at time zone 'Asia/Kolkata')::int + 1) % 7)::smallint]),
       ('00000000-0000-0000-0000-00000000000b', 'SAVE10', 'Other tenant', 'percent', 9000, null, 0, null, false, '{qr,pos}', false, null);

begin;
set local role service_role;
do $$
declare q jsonb;
begin
  q := public.quote_promotions('00000000-0000-0000-0000-00000000000a', tst.main_branch(), 'pos', 30000, 'save10', null);
  perform tst.eq((q->'coupon'->>'discount_minor')::numeric, 2000, 'percent coupon capped at its maximum (code is case-insensitive)');
  q := public.quote_promotions('00000000-0000-0000-0000-00000000000a', tst.main_branch(), 'pos', 15000, 'SAVE10', null);
  perform tst.eq(q->>'code_problem', 'min_order:20000', 'minimum order explained');
  q := public.quote_promotions('00000000-0000-0000-0000-00000000000a', tst.main_branch(), 'qr', 30000, 'NOPE', null);
  perform tst.eq(q->>'code_problem', 'not_found', 'unknown code');
  q := public.quote_promotions('00000000-0000-0000-0000-00000000000a', tst.main_branch(), 'pos', 30000, 'AUTO-WELCOME', null);
  perform tst.eq(q->>'code_problem', 'not_found', 'offers cannot be typed in as codes');
  q := public.quote_promotions('00000000-0000-0000-0000-00000000000a', tst.main_branch(), 'pos', 30000, null, '+919811100009');
  perform tst.eq(q->'coupon'->>'name', 'Welcome ₹30', 'first-order offer applied by itself for a new number');
  perform tst.eq(case when q->'offers' @> '[{"name":"Happy hour"}]' then 1 else 0 end, 0, 'offer outside its days is not on');
  q := public.quote_promotions('00000000-0000-0000-0000-00000000000a', tst.main_branch(), 'qr', 30000, null, '+919811100009');
  perform tst.eq(case when q->'coupon' = 'null'::jsonb then 1 else 0 end, 1, 'POS-only offer not given on QR');
  perform tst.eq(case when q->'loyalty' is not null and q->'customer' = 'null'::jsonb then 1 else 0 end, 1, 'loyalty rules in the quote, unknown customer');
end $$;
commit;

begin;
set local role service_role;
-- coupon order, paid in cash
select tst.pos_promo('promo-key-000000000000001', 2, 2000, '+919811100001', 'SAVE10', 0, true);
select tst.expect_hint($q$select tst.pos_promo('promo-key-000000000000002', 2, 3000, '+919811100001', 'SAVE10', 0)$q$,
  'promotion_mismatch', 'a discount bigger than the coupon is refused');
select tst.expect_hint($q$select tst.pos_promo('promo-key-000000000000003', 1, 2000, '+919811100001', 'SAVE10', 0)$q$,
  'coupon_min_order', 'coupon refused under its minimum order');
select tst.expect_error($q$do $x$ begin
    perform public.create_pos_order('00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000003', tst.main_branch(),
      'promo-key-000000000000004', tst.promo_order(1, 1000, null), tst.promo_items(1, 1000));
    execute 'set constraints all immediate';
  end $x$$q$, '23514', 'an order discount without a coupon or points is refused');
-- usage limit
select tst.pos_promo('promo-key-000000000000005', 1, 5000, '+919811100002', 'FLAT50', 0);
select tst.expect_hint($q$select tst.pos_promo('promo-key-000000000000006', 1, 5000, '+919811100003', 'FLAT50', 0)$q$,
  'coupon_used_up', 'coupon usage limit enforced');
commit;

-- QR checkout with a code
begin;
set local role service_role;
select public.create_qr_order_v2('00000000-0000-0000-0000-00000000000a', 'tok_bbbbbbbbbbbbbbbbbbbbbb', 'promo-qr-key-000000000001',
  tst.promo_order(2, 2000, '+919811100004'), tst.promo_items(2, 2000), '{}', tst.coupon('SAVE10'));
select tst.expect_hint($q$select public.create_qr_order_v2('00000000-0000-0000-0000-00000000000a', 'tok_bbbbbbbbbbbbbbbbbbbbbb', 'promo-qr-key-000000000002',
  tst.promo_order(2, 3000, '+919811100004'), tst.promo_items(2, 3000), '{}', tst.coupon('AUTO-WELCOME'))$q$,
  'coupon_wrong_channel', 'POS-only offer refused on a QR order');
commit;
do $$ begin
  perform tst.eq((select coupon_discount_minor from public.orders where idempotency_key = 'promo-qr-key-000000000001'), 2000, 'QR order takes a coupon');
end $$;

-- complete + pay the first order: stats and points
update public.orders set status = 'accepted' where idempotency_key = 'promo-key-000000000000001';
update public.orders set status = 'preparing' where idempotency_key = 'promo-key-000000000000001';
update public.orders set status = 'ready' where idempotency_key = 'promo-key-000000000000001';
update public.orders set status = 'completed' where idempotency_key = 'promo-key-000000000000001';
-- cancelling the FLAT50 order frees its use
select set_config('app.transition_reason', 'test', false);
update public.orders set status = 'cancelled', cancel_reason = 'test' where idempotency_key = 'promo-key-000000000000005';

do $$
declare o public.orders;
begin
  select * into o from public.orders where idempotency_key = 'promo-key-000000000000001';
  perform tst.eq(o.discount_minor, 2000, 'coupon discount stored on the order');
  perform tst.eq(o.coupon_discount_minor, 2000, 'order records the coupon part');
  perform tst.eq(o.total_minor, 29400, 'tax charged on the discounted amount');
  perform tst.eq((select count(*) from public.coupon_redemptions where order_id = o.id and discount_minor = 2000), 1, 'redemption recorded');
  perform tst.eq(tst.points('+919811100001'), 14, 'points earned on completion: 5 per ₹100 of ₹294');
  perform tst.eq((select total_orders from public.customers where phone = '+919811100001' and tenant_id = o.tenant_id), 1, 'visit counted');
  perform tst.eq((select total_spent_minor from public.customers where phone = '+919811100001' and tenant_id = o.tenant_id), 29400, 'spend counted');
  perform tst.eq((select count(*) from public.coupon_redemptions r join public.orders x on x.id = r.order_id
                   where x.idempotency_key = 'promo-key-000000000000005' and r.reversed_at is not null), 1, 'cancelled order frees the coupon use');
end $$;

-- staff adjustments
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000003"}', true);
select tst.expect_error($q$select public.adjust_loyalty_points((select id from public.customers where phone = '+919811100001'), 100, 'gift')$q$,
  '42501', 'cashier cannot give points');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
select public.adjust_loyalty_points((select id from public.customers where phone = '+919811100001'), 100, 'Welcome gift');
select tst.expect_error($q$select public.adjust_loyalty_points((select id from public.customers where phone = '+919811100001'), -1000, 'too many')$q$,
  '23514', 'adjustment cannot make the balance negative');
select tst.expect_error($q$select public.adjust_loyalty_points((select id from public.customers where phone = '+919811100001'), 5, '')$q$,
  '23514', 'adjustment needs a reason');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"b0000000-0000-0000-0000-000000000001"}', true);
select tst.expect_error($q$select public.adjust_loyalty_points((select id from public.customers where phone = '+919811100001' and tenant_id = '00000000-0000-0000-0000-00000000000a'), 5, 'cross tenant')$q$,
  '42501', 'another tenant cannot give points');
commit;

-- redeem at the POS
begin;
set local role service_role;
select tst.expect_hint($q$select tst.pos_promo('promo-key-000000000000007', 1, 8000, '+919811100001', null, 80)$q$,
  'points_over_cap', 'points cannot pay more than the allowed share of the bill');
select tst.expect_hint($q$select tst.pos_promo('promo-key-000000000000008', 10, 50000, '+919811100001', null, 500)$q$,
  'points_insufficient', 'cannot use more points than the balance');
select tst.expect_hint($q$select tst.pos_promo('promo-key-000000000000009', 1, 500, '+919811100001', null, 5)$q$,
  'points_below_min', 'minimum points to redeem enforced');
select tst.pos_promo('promo-key-000000000000010', 1, 2000, '+919811100001', null, 20);
select tst.pos_promo('promo-key-000000000000010', 1, 2000, '+919811100001', null, 20);
commit;

do $$ begin
  perform tst.eq(tst.points('+919811100001'), 94, 'points redeemed once (retry does not redeem twice): 14 + 100 - 20');
  perform tst.eq((select loyalty_points_redeemed from public.orders where idempotency_key = 'promo-key-000000000000010'), 20, 'order records points used');
end $$;
select set_config('app.transition_reason', 'test', false);
update public.orders set status = 'cancelled', cancel_reason = 'customer left' where idempotency_key = 'promo-key-000000000000010';
do $$ begin
  perform tst.eq(tst.points('+919811100001'), 114, 'cancelled bill gives the points back');
  perform tst.eq((select count(*) from public.loyalty_transactions t join public.customers c on c.id = (select customer_id from public.loyalty_accounts where id = t.account_id)
                   where c.phone = '+919811100001'), 4, 'every change is in the ledger (earn, adjust, redeem, reversal)');
  perform tst.eq((select count(*) from public.audit_logs where action = 'loyalty.adjusted'), 1, 'adjustments audited');
end $$;

-- refund of a completed bill takes earned points back
select set_config('app.transition_reason', 'test', false);
update public.orders set status = 'refunded' where idempotency_key = 'promo-key-000000000000001';
do $$ begin
  perform tst.eq(tst.points('+919811100001'), 100, 'refund takes the earned points back');
  perform tst.eq((select total_orders from public.customers where phone = '+919811100001' and tenant_id = '00000000-0000-0000-0000-00000000000a'), 0, 'refund removes the visit');
end $$;


-- =============================================================================
-- Phase 8: stock adjustments, recipes, purchase orders, goods receipts
-- =============================================================================
create function tst.branch_a() returns uuid language sql stable as $$
  select id from public.branches where tenant_id = '00000000-0000-0000-0000-00000000000a' order by created_at limit 1 $$;
create function tst.stock(p_ing uuid) returns numeric language sql stable security definer as $$
  select coalesce((select quantity from public.ingredient_stock where branch_id = tst.branch_a() and ingredient_id = p_ing), 0) $$;
create function tst.unit(p_code text) returns uuid language sql stable as $$
  select id from public.units where tenant_id is null and code = p_code $$;
grant execute on all functions in schema tst to authenticated, anon;

-- A supplier and a third ingredient (milk, held in litres)
insert into public.suppliers (id, tenant_id, name) values
  ('5a000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'Fresh Farms');
insert into public.ingredients (id, tenant_id, name, unit_id, min_stock)
values ('f000000a-0000-0000-0000-000000000003', '00000000-0000-0000-0000-00000000000a', 'Milk', tst.unit('l'), 5);

-- direct writes to the ledger-backed tables are refused
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
select tst.expect_error($q$insert into public.stock_adjustments (tenant_id, branch_id, kind, status) values ('00000000-0000-0000-0000-00000000000a', tst.branch_a(), 'wastage', 'posted')$q$,
  '42501', 'stock adjustments only through post_stock_adjustment');
select tst.expect_error($q$insert into public.purchase_orders (tenant_id, branch_id, supplier_id, po_number) values ('00000000-0000-0000-0000-00000000000a', tst.branch_a(), '5a000000-0000-0000-0000-000000000001', 'PO-9')$q$,
  '42501', 'purchase orders only through save_purchase_order');
select tst.expect_error($q$insert into public.recipes (tenant_id, product_id) values ('00000000-0000-0000-0000-00000000000a', 'd000000a-0000-0000-0000-000000000001')$q$,
  '42501', 'recipes only through save_recipe');
commit;

-- stock count, wastage, permissions
select set_config('tst.bun_before', tst.stock('f000000a-0000-0000-0000-000000000001')::text, false);
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000003"}', true);
select tst.expect_error($q$select public.post_stock_adjustment('00000000-0000-0000-0000-00000000000a', tst.branch_a(), 'wastage', null,
  '[{"ingredient_id":"f000000a-0000-0000-0000-000000000001","quantity":1}]')$q$, '42501', 'cashier cannot adjust stock');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000004"}', true);
select public.post_stock_adjustment('00000000-0000-0000-0000-00000000000a', tst.branch_a(), 'stock_count', 'Monday count',
  '[{"ingredient_id":"f000000a-0000-0000-0000-000000000001","quantity":40},{"ingredient_id":"f000000a-0000-0000-0000-000000000003","quantity":2}]');
select public.post_stock_adjustment('00000000-0000-0000-0000-00000000000a', tst.branch_a(), 'wastage', null,
  '[{"ingredient_id":"f000000a-0000-0000-0000-000000000001","quantity":3,"reason":"dropped"}]');
select tst.expect_hint($q$select public.post_stock_adjustment('00000000-0000-0000-0000-00000000000a', tst.branch_a(), 'wastage', null,
  '[{"ingredient_id":"f000000a-0000-0000-0000-000000000001","quantity":-3}]')$q$, 'bad_quantity', 'wastage must be a positive quantity');
select tst.expect_hint($q$select public.post_stock_adjustment('00000000-0000-0000-0000-00000000000a', tst.branch_a(), 'wastage', null,
  '[{"ingredient_id":"f000000a-0000-0000-0000-000000000001","quantity":999}]')$q$, 'exceeds_stock', 'wastage cannot exceed the stock on hand');
select tst.expect_hint($q$select public.post_stock_adjustment('00000000-0000-0000-0000-00000000000a', tst.branch_a(), 'stock_count', null,
  '[{"ingredient_id":"f000000a-0000-0000-0000-000000000001","quantity":37}]')$q$, 'no_change', 'a count that matches changes nothing');
select tst.expect_hint($q$select public.post_stock_adjustment('00000000-0000-0000-0000-00000000000a', tst.branch_a(), 'wastage', null,
  '[{"ingredient_id":"f000000b-0000-0000-0000-000000000001","quantity":1}]')$q$, 'bad_ingredient', 'cannot touch another tenant''s ingredient');
commit;
do $$ begin
  perform tst.eq(tst.stock('f000000a-0000-0000-0000-000000000001'), 37, 'stock count sets the balance, wastage takes it off');
  perform tst.eq(tst.stock('f000000a-0000-0000-0000-000000000003'), 2, 'count of a new ingredient creates its balance');
  perform tst.eq((select count(*) from public.stock_movements where movement_type = 'wastage' and reason = 'dropped'), 1, 'wastage is a ledger row with its reason');
  perform tst.eq((select count(*) from public.ingredient_stock_levels where ingredient_id = 'f000000a-0000-0000-0000-000000000003' and branch_id = tst.branch_a() and is_low), 1, 'milk below minimum shows as low stock');
end $$;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"b0000000-0000-0000-0000-000000000001"}', true);
select tst.expect_error($q$select public.post_stock_adjustment('00000000-0000-0000-0000-00000000000a', tst.branch_a(), 'wastage', null,
  '[{"ingredient_id":"f000000a-0000-0000-0000-000000000001","quantity":1}]')$q$, '42501', 'another tenant cannot adjust stock');
commit;

-- recipes are versioned and unit-checked
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000003"}', true);
select tst.expect_error($q$select public.save_recipe('00000000-0000-0000-0000-00000000000a', 'd000000a-0000-0000-0000-000000000001', null, 1, null, '[]')$q$,
  '42501', 'cashier cannot edit recipes');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
select tst.expect_hint(format($q$select public.save_recipe('00000000-0000-0000-0000-00000000000a', 'd000000a-0000-0000-0000-000000000001', null, 1, null,
  '[{"ingredient_id":"f000000a-0000-0000-0000-000000000003","quantity":50,"unit_id":"%s"}]')$q$, tst.unit('g')), 'unit_mismatch', 'grams cannot measure milk held in litres');
select public.save_recipe('00000000-0000-0000-0000-00000000000a', 'd000000a-0000-0000-0000-000000000001', null, 1, 'v2',
  format('[{"ingredient_id":"f000000a-0000-0000-0000-000000000001","quantity":1,"unit_id":"%s"},{"ingredient_id":"f000000a-0000-0000-0000-000000000003","quantity":250,"unit_id":"%s","wastage_bps":0}]',
         tst.unit('pc'), tst.unit('ml'))::jsonb);
commit;
do $$ begin
  perform tst.eq((select count(*) from public.recipes where product_id = 'd000000a-0000-0000-0000-000000000001'), 2, 'saving a recipe keeps the old version');
  perform tst.eq((select count(*) from public.recipes where product_id = 'd000000a-0000-0000-0000-000000000001' and is_current), 1, 'exactly one current recipe');
  perform tst.eq((select version from public.recipes where product_id = 'd000000a-0000-0000-0000-000000000001' and is_current), 2, 'new version number');
end $$;

-- an order now deducts the new recipe (bun 1 pc + milk 250 ml = 0.25 l)
begin;
insert into public.orders (id, tenant_id, branch_id, order_type, source, status, subtotal_minor, tax_minor, total_minor, idempotency_key)
values ('0a000000-0000-0000-0000-0000000000f8', '00000000-0000-0000-0000-00000000000a', tst.branch_a(), 'takeaway', 'pos', 'confirmed', 30000, 0, 30000, 'phase8-order-1');
insert into public.order_items (tenant_id, order_id, product_id, product_name, unit_price_minor, quantity, line_subtotal_minor, line_total_minor)
values ('00000000-0000-0000-0000-00000000000a', '0a000000-0000-0000-0000-0000000000f8', 'd000000a-0000-0000-0000-000000000001', 'Classic Chicken Burger', 15000, 2, 30000, 30000);
commit;
select set_config('app.transition_reason', 'test', false);
update public.orders set status = 'accepted' where id = '0a000000-0000-0000-0000-0000000000f8';
update public.orders set status = 'preparing' where id = '0a000000-0000-0000-0000-0000000000f8';
update public.orders set status = 'ready' where id = '0a000000-0000-0000-0000-0000000000f8';
update public.orders set payment_status = 'paid' where id = '0a000000-0000-0000-0000-0000000000f8';
update public.orders set status = 'completed' where id = '0a000000-0000-0000-0000-0000000000f8';
do $$ begin
  perform tst.eq(tst.stock('f000000a-0000-0000-0000-000000000001'), 35, 'completed order deducts 2 buns');
  perform tst.eq(tst.stock('f000000a-0000-0000-0000-000000000003'), 1.5, 'and 2 × 250 ml of milk, converted to litres');
end $$;

-- purchase order → approval → receipt
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000004"}', true);
select set_config('tst.po', public.save_purchase_order('00000000-0000-0000-0000-00000000000a', null, tst.branch_a(), '5a000000-0000-0000-0000-000000000001',
  null, 'weekly', format('[{"ingredient_id":"f000000a-0000-0000-0000-000000000003","quantity":10,"unit_id":"%s","unit_cost_minor":6000,"tax_rate_bps":500},
                           {"ingredient_id":"f000000a-0000-0000-0000-000000000001","quantity":2,"unit_id":"%s","unit_cost_minor":10000}]',
                         tst.unit('l'), tst.unit('dz'))::jsonb)::text, false);
select tst.expect_hint($q$select public.receive_goods('00000000-0000-0000-0000-00000000000a', tst.branch_a(), '5a000000-0000-0000-0000-000000000001',
  current_setting('tst.po')::uuid, null, '[]')$q$, 'no_items', 'receipt needs lines');
select public.set_purchase_order_status(current_setting('tst.po')::uuid, 'submit');
select tst.expect_error($q$select public.set_purchase_order_status(current_setting('tst.po')::uuid, 'approve')$q$, '42501', 'manager without purchases.approve cannot approve');
commit;
do $$ begin
  perform tst.eq((select subtotal_minor from public.purchase_orders where id = current_setting('tst.po')::uuid), 80000, 'PO subtotal computed in the database');
  perform tst.eq((select tax_minor from public.purchase_orders where id = current_setting('tst.po')::uuid), 3000, 'PO tax per line');
  perform tst.eq((select po_number from public.purchase_orders where id = current_setting('tst.po')::uuid), 'PO-0001', 'PO numbered per tenant');
end $$;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000004"}', true);
select tst.expect_hint(format($q$select public.receive_goods('00000000-0000-0000-0000-00000000000a', tst.branch_a(), '5a000000-0000-0000-0000-000000000001',
  current_setting('tst.po')::uuid, null, '[{"po_item_id":"%s","ingredient_id":"f000000a-0000-0000-0000-000000000003","quantity":4,"unit_id":"%s","unit_cost_minor":6000}]')$q$,
  (select id from public.purchase_order_items where purchase_order_id = current_setting('tst.po')::uuid and ingredient_id = 'f000000a-0000-0000-0000-000000000003'), tst.unit('l')),
  'po_not_approved', 'cannot receive an unapproved PO');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
select public.set_purchase_order_status(current_setting('tst.po')::uuid, 'approve');
select tst.expect_error($q$select public.save_purchase_order('00000000-0000-0000-0000-00000000000a', current_setting('tst.po')::uuid, tst.branch_a(), '5a000000-0000-0000-0000-000000000001', null, null,
  '[{"ingredient_id":"f000000a-0000-0000-0000-000000000003","quantity":1,"unit_id":"00000000-0000-0000-0000-000000000000","unit_cost_minor":1}]')$q$, '23514', 'approved PO cannot be edited');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000004"}', true);
select tst.expect_hint(format($q$select public.receive_goods('00000000-0000-0000-0000-00000000000a', tst.branch_a(), '5a000000-0000-0000-0000-000000000001',
  current_setting('tst.po')::uuid, null, '[{"po_item_id":"%s","ingredient_id":"f000000a-0000-0000-0000-000000000003","quantity":11,"unit_id":"%s","unit_cost_minor":6000}]')$q$,
  (select id from public.purchase_order_items where purchase_order_id = current_setting('tst.po')::uuid and ingredient_id = 'f000000a-0000-0000-0000-000000000003'), tst.unit('l')),
  'over_receipt', 'cannot receive more than ordered');
select public.receive_goods('00000000-0000-0000-0000-00000000000a', tst.branch_a(), '5a000000-0000-0000-0000-000000000001', current_setting('tst.po')::uuid, 'first delivery',
  format('[{"po_item_id":"%s","ingredient_id":"f000000a-0000-0000-0000-000000000003","quantity":4,"unit_id":"%s","unit_cost_minor":6200,"batch_code":"M1","expires_on":"2030-01-01"},
           {"po_item_id":"%s","ingredient_id":"f000000a-0000-0000-0000-000000000001","quantity":2,"unit_id":"%s","unit_cost_minor":10000}]',
    (select id from public.purchase_order_items where purchase_order_id = current_setting('tst.po')::uuid and ingredient_id = 'f000000a-0000-0000-0000-000000000003'), tst.unit('l'),
    (select id from public.purchase_order_items where purchase_order_id = current_setting('tst.po')::uuid and ingredient_id = 'f000000a-0000-0000-0000-000000000001'), tst.unit('dz'))::jsonb);
commit;
do $$ begin
  perform tst.eq(tst.stock('f000000a-0000-0000-0000-000000000003'), 5.5, 'received milk added to stock');
  perform tst.eq(tst.stock('f000000a-0000-0000-0000-000000000001'), 59, '2 dozen buns = 24 pieces added');
  perform tst.eq((select last_cost_minor from public.ingredients where id = 'f000000a-0000-0000-0000-000000000001'), 833, 'cost per stock unit: ₹100 a dozen = ₹8.33 a piece');
  perform tst.eq((select last_cost_minor from public.ingredients where id = 'f000000a-0000-0000-0000-000000000003'), 6200, 'ingredient cost follows the latest receipt');
  perform tst.eq((select status::text from public.purchase_orders where id = current_setting('tst.po')::uuid), 'partially_received', 'PO partly received');
  perform tst.eq((select count(*) from public.stock_batches where batch_code = 'M1' and expires_on = '2030-01-01'), 1, 'batch and expiry recorded');
  perform tst.eq((select receipt_number from public.goods_receipts where purchase_order_id = current_setting('tst.po')::uuid), 'GRN-0001', 'receipt numbered');
  perform tst.eq((select count(*) from public.audit_logs where action = 'goods.received'), 1, 'receipt audited');
end $$;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000004"}', true);
select public.receive_goods('00000000-0000-0000-0000-00000000000a', tst.branch_a(), '5a000000-0000-0000-0000-000000000001', current_setting('tst.po')::uuid, null,
  format('[{"po_item_id":"%s","ingredient_id":"f000000a-0000-0000-0000-000000000003","quantity":6,"unit_id":"%s","unit_cost_minor":6000}]',
    (select id from public.purchase_order_items where purchase_order_id = current_setting('tst.po')::uuid and ingredient_id = 'f000000a-0000-0000-0000-000000000003'), tst.unit('l'))::jsonb);
select tst.expect_hint($q$select public.set_purchase_order_status(current_setting('tst.po')::uuid, 'cancel', 'changed mind')$q$, 'bad_transition', 'received PO cannot be cancelled');
-- direct purchase without a PO
select public.receive_goods('00000000-0000-0000-0000-00000000000a', tst.branch_a(), '5a000000-0000-0000-0000-000000000001', null, 'market run',
  format('[{"ingredient_id":"f000000a-0000-0000-0000-000000000002","quantity":500,"unit_id":"%s","unit_cost_minor":20}]', tst.unit('ml'))::jsonb);
commit;
do $$ begin
  perform tst.eq((select status::text from public.purchase_orders where id = current_setting('tst.po')::uuid), 'received', 'PO fully received');
  perform tst.eq(tst.stock('f000000a-0000-0000-0000-000000000003'), 11.5, 'second delivery added');
  perform tst.eq((select last_cost_minor from public.ingredients where id = 'f000000a-0000-0000-0000-000000000002'), 20000, 'direct purchase: ₹0.20 per ml = ₹200 per litre');
end $$;

-- -----------------------------------------------------------------------------
-- Phase 9: reports and plan features
-- -----------------------------------------------------------------------------
\echo '-- reports'
create table tst.rep (k text primary key, v jsonb);
grant all on tst.rep to authenticated;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
insert into tst.rep values
  ('sales',  public.report('00000000-0000-0000-0000-00000000000a', 'sales',  null, current_date - 60, current_date + 1)),
  ('items',  public.report('00000000-0000-0000-0000-00000000000a', 'items',  null, current_date - 60, current_date + 1)),
  ('hours',  public.report('00000000-0000-0000-0000-00000000000a', 'hours',  null, current_date - 60, current_date + 1)),
  ('staff',  public.report('00000000-0000-0000-0000-00000000000a', 'staff',  null, current_date - 60, current_date + 1)),
  ('profit', public.report('00000000-0000-0000-0000-00000000000a', 'profit', null, current_date - 60, current_date + 1)),
  ('main',   public.report('00000000-0000-0000-0000-00000000000a', 'sales',  tst.main_branch(), current_date - 60, current_date + 1));
select tst.expect_hint($q$select public.report('00000000-0000-0000-0000-00000000000a', 'sales', null, current_date, current_date - 1)$q$,
  'bad_range', 'report: end before start is refused');
select tst.expect_hint($q$select public.report('00000000-0000-0000-0000-00000000000a', 'sales', null, current_date - 400, current_date)$q$,
  'range_too_long', 'report: more than a year is refused');
select tst.expect_hint($q$select public.report('00000000-0000-0000-0000-00000000000a', 'nope', null, current_date, current_date)$q$,
  'bad_kind', 'report: unknown kind is refused');
commit;
do $$
declare s jsonb := (select v from tst.rep where k = 'sales'); i jsonb := (select v from tst.rep where k = 'items');
        h jsonb := (select v from tst.rep where k = 'hours'); st jsonb := (select v from tst.rep where k = 'staff');
        pr jsonb := (select v from tst.rep where k = 'profit'); m jsonb := (select v from tst.rep where k = 'main');
        v_orders int; v_total bigint; v_items bigint; v_food bigint;
begin
  select count(*), coalesce(sum(total_minor), 0) into v_orders, v_total from public.orders
   where tenant_id = '00000000-0000-0000-0000-00000000000a' and status not in ('cancelled', 'refunded')
     and business_date between current_date - 60 and current_date + 1;
  perform tst.eq((v_orders > 0)::text, 'true', 'report fixtures: there are orders to report');
  perform tst.eq((s->>'orders')::int, v_orders, 'sales report counts every non-cancelled order');
  perform tst.eq((s->>'total_minor')::bigint, v_total, 'sales report total matches the orders');
  perform tst.eq((s->>'net_minor')::bigint + (s->>'tax_minor')::bigint, v_total, 'net + tax = total');
  perform tst.eq((select sum((d->>'total_minor')::bigint) from jsonb_array_elements(s->'by_day') d), v_total, 'daily totals add up');
  perform tst.eq(jsonb_array_length(s->'by_day'), 62, 'one row per day in the range');
  perform tst.eq((select sum((x.value->>'total_minor')::bigint) from jsonb_each(s->'by_source') x), v_total, 'by source adds up');
  perform tst.eq((select coalesce(sum((x.value->>'amount_minor')::bigint), 0) from jsonb_each(s->'by_payment') x),
    (select coalesce(sum(p.amount_minor - p.refunded_minor), 0) from public.payments p join public.orders o on o.id = p.order_id
      where o.tenant_id = '00000000-0000-0000-0000-00000000000a' and o.status not in ('cancelled', 'refunded')
        and o.business_date between current_date - 60 and current_date + 1 and p.status in ('captured', 'partially_refunded')),
    'by payment method matches captured payments');
  perform tst.eq((m->>'orders')::int, (select count(*) from public.orders where branch_id = tst.main_branch()
     and status not in ('cancelled', 'refunded') and business_date between current_date - 60 and current_date + 1), 'branch filter');
  select coalesce(sum(oi.line_total_minor), 0) into v_items from public.order_items oi join public.orders o on o.id = oi.order_id
   where o.tenant_id = '00000000-0000-0000-0000-00000000000a' and o.status not in ('cancelled', 'refunded')
     and o.business_date between current_date - 60 and current_date + 1 and oi.kitchen_status <> 'cancelled';
  perform tst.eq((i->>'revenue_minor')::bigint, v_items, 'item revenue matches the bill lines');
  perform tst.eq((select sum((x->>'revenue_minor')::bigint) from jsonb_array_elements(i->'categories') x), v_items, 'categories add up');
  perform tst.eq((select sum((x->>'orders')::int) from jsonb_array_elements(h->'by_hour') x), v_orders, 'peak hours count every order');
  perform tst.eq((select sum((x->>'orders')::int) from jsonb_array_elements(h->'cells') x), v_orders, 'heatmap counts every order');
  perform tst.eq((select sum((x->>'pos_orders')::int) from jsonb_array_elements(st->'staff') x) + (st->>'qr_orders')::int,
    (select count(*) from public.orders where tenant_id = '00000000-0000-0000-0000-00000000000a' and status not in ('cancelled', 'refunded')
       and business_date between current_date - 60 and current_date + 1 and (source = 'qr' or (source = 'pos' and created_by is not null))),
    'staff report: POS orders by cashier + QR orders');
  perform tst.eq((select count(*) from jsonb_array_elements(st->'staff') x where x->>'name' = 'Cashier A'), 1, 'staff report names the cashier');
  select coalesce(round(sum(-m.quantity * m.unit_cost_minor)), 0) into v_food from public.stock_movements m
   where m.tenant_id = '00000000-0000-0000-0000-00000000000a' and m.movement_type in ('sale_deduction', 'sale_reversal')
     and m.unit_cost_minor is not null and (m.created_at at time zone 'Asia/Kolkata')::date between current_date - 60 and current_date + 1;
  perform tst.eq((pr->>'food_cost_minor')::bigint, v_food, 'profit: food cost from the stock ledger');
  perform tst.eq((pr->>'net_sales_minor')::bigint, (s->>'net_minor')::bigint, 'profit: net sales = sales report net');
  perform tst.eq((pr->>'uncosted_wastage')::bigint, (select count(*) from public.stock_movements where tenant_id = '00000000-0000-0000-0000-00000000000a' and movement_type = 'wastage' and unit_cost_minor is null and created_at::date between current_date - 60 and current_date + 1), 'profit: uncosted wastage counted');
end $$;

begin;
select set_config('tst.branch_a', tst.main_branch()::text, true);
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000002"}', true);
select tst.expect_error($q$select public.report('00000000-0000-0000-0000-00000000000a', 'sales', null, current_date, current_date)$q$,
  '42501', 'kitchen staff cannot see reports');
select set_config('request.jwt.claims', '{"sub":"b0000000-0000-0000-0000-000000000001"}', true);
select tst.expect_error($q$select public.report('00000000-0000-0000-0000-00000000000a', 'sales', null, current_date, current_date)$q$,
  '42501', 'another tenant''s owner cannot see reports');
select tst.expect_error($q$select public.report('00000000-0000-0000-0000-00000000000b', 'sales', current_setting('tst.branch_a')::uuid, current_date, current_date)$q$,
  '42501', 'cannot report on another tenant''s branch');
commit;

\echo '-- plan features'
-- Starter-like plan: no inventory, CRM, loyalty, WhatsApp or advanced reports.
select public.sync_tenant_state('00000000-0000-0000-0000-00000000000a', 'active', 'starter', '{qr_ordering,pos,orders,menu,tables,basic_reports}', '{}');
select set_config('tst.exp_cat', (select id::text from public.expense_categories where tenant_id = '00000000-0000-0000-0000-00000000000a' limit 1), false);
do $$ begin
  perform tst.eq((app.permission_feature('kitchen.update') is null)::text, 'true', 'kitchen permissions are never plan-gated');
  perform tst.eq((app.permission_feature('orders.update_status') is null)::text, 'true', 'order permissions are never plan-gated');
  perform tst.eq(app.permission_feature('inventory.manage'), 'inventory', 'inventory needs the inventory feature');
end $$;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
do $$ begin
  perform tst.eq((select count(*) from public.ingredients), 0, 'owner without the inventory feature sees no ingredients');
  perform tst.eq((select count(*) from public.customers), 0, 'owner without CRM sees no customers');
  perform tst.eq((select count(*) from public.suppliers), 0, 'owner without purchasing sees no suppliers');
  perform tst.eq(jsonb_typeof(public.report('00000000-0000-0000-0000-00000000000a', 'sales', null, current_date - 1, current_date)), 'object',
                 'basic sales report still works');
end $$;
select tst.expect_error($q$select public.post_stock_adjustment('00000000-0000-0000-0000-00000000000a', tst.branch_a(), 'wastage', null,
  '[{"ingredient_id":"f000000a-0000-0000-0000-000000000001","quantity":1}]')$q$, '42501', 'no stock changes without the inventory feature');
select tst.expect_hint($q$select public.report('00000000-0000-0000-0000-00000000000a', 'items', null, current_date - 1, current_date)$q$,
  'not_in_plan', 'advanced reports need the advanced_reports feature');
select tst.expect_error($q$insert into public.expenses (tenant_id, category_id, amount_minor, expense_date)
  values ('00000000-0000-0000-0000-00000000000a', current_setting('tst.exp_cat')::uuid, 100, current_date)$q$,
  '42501', 'no expenses without the expenses feature');
commit;
begin;
set local role service_role;
do $$ declare q jsonb; begin
  q := public.quote_promotions('00000000-0000-0000-0000-00000000000a', tst.main_branch(), 'pos', 30000, 'SAVE10', null);
  perform tst.eq(q->>'code_problem', 'not_in_plan', 'codes don''t work without the loyalty feature');
  perform tst.eq((q->'loyalty' is null or jsonb_typeof(q->'loyalty') = 'null')::text, 'true', 'points are off without the loyalty feature');
  perform tst.eq(jsonb_array_length(q->'offers'), 0, 'no automatic offers without the loyalty feature');
end $$;
select tst.expect_hint($q$select public.create_pos_order_v2('00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000003', tst.main_branch(),
  'p9-coupon-key-000000000001', tst.promo_order(2, 3000, null), tst.promo_items(2, 3000), '[]'::jsonb, tst.coupon('SAVE10'), 0)$q$,
  'coupon_not_in_plan', 'a coupon can''t be applied at the POS without the loyalty feature');
commit;
select public.sync_tenant_state('00000000-0000-0000-0000-00000000000a', 'active', 'starter', '{orders,menu,tables,basic_reports}', '{}');
begin;
set local role service_role;
select tst.expect_hint($q$select public.create_qr_order_v2('00000000-0000-0000-0000-00000000000a', 'tok_bbbbbbbbbbbbbbbbbbbbbb', 'p9-qr-key-00000000000001',
  tst.qr_order(1), tst.qr_items(1), '{}'::jsonb, null)$q$, 'not_in_plan', 'QR ordering needs the qr_ordering feature');
select tst.expect_error($q$select public.create_pos_order('00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000003',
  tst.main_branch(), 'p9-pos-key-000000000000001', tst.pos_order(1), tst.qr_items(1))$q$, '42501', 'POS billing needs the pos feature');
commit;
select public.sync_tenant_state('00000000-0000-0000-0000-00000000000a', 'active', 'starter', '{qr_ordering,pos,orders,menu,tables,basic_reports,kitchen_display,inventory,recipes,suppliers,expenses,crm,loyalty,whatsapp,advanced_reports,staff_management,multi_branch}', '{}');


-- =============================================================================
-- Phase 10: AI assistant (permission, plan, on/off switch, rate limit, usage log)
-- =============================================================================
\echo '--- phase 10: assistant'
select public.sync_tenant_state('00000000-0000-0000-0000-00000000000a', 'active', 'starter', '{qr_ordering,pos,orders,menu,tables,basic_reports,kitchen_display,inventory,recipes,suppliers,expenses,crm,loyalty,whatsapp,advanced_reports,staff_management,multi_branch,ai_assistant}', '{}');
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000004"}', true);
select tst.expect_hint($q$select public.assistant_begin('00000000-0000-0000-0000-00000000000a')$q$, 'assistant_off', 'assistant is off until the business turns it on');
select tst.expect_hint($q$select public.set_assistant_enabled('00000000-0000-0000-0000-00000000000a', true)$q$, 'forbidden', 'a manager cannot switch the assistant on');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000003"}', true);
select tst.expect_hint($q$select public.assistant_begin('00000000-0000-0000-0000-00000000000a')$q$, 'forbidden', 'a cashier cannot use the assistant');
select tst.expect_error($q$insert into public.assistant_usage (tenant_id, user_id) values ('00000000-0000-0000-0000-00000000000a', auth.uid())$q$, '42501', 'usage rows cannot be written directly');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
select public.set_assistant_enabled('00000000-0000-0000-0000-00000000000a', true);
do $$ begin
  perform tst.eq((select assistant_enabled from public.business_profile where tenant_id = '00000000-0000-0000-0000-00000000000a')::text, 'true', 'owner switches the assistant on');
  perform tst.eq((select count(*) from public.audit_logs where tenant_id = '00000000-0000-0000-0000-00000000000a' and action = 'assistant.enabled'), 1, 'switching it on is audited');
end $$;
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000004"}', true);
do $$ declare v uuid; begin
  v := public.assistant_begin('00000000-0000-0000-0000-00000000000a');
  perform set_config('tst.usage', v::text, false);
  perform public.assistant_finish(v, 'ok', 'claude-opus-5-5', 1200, 300, 900, 2);
  perform tst.eq((select outcome from public.assistant_usage where id = v), 'ok', 'a question is logged and closed');
  perform tst.eq((select tool_calls from public.assistant_usage where id = v), 2, 'tool calls are recorded');
  perform public.assistant_finish(v, 'error', 'x', 0, 0, 0, 0);
  perform tst.eq((select outcome from public.assistant_usage where id = v), 'ok', 'a closed question cannot be rewritten');
end $$;
select tst.expect_hint($q$select public.assistant_finish(current_setting('tst.usage')::uuid, 'hacked', 'x', 0, 0, 0, 0)$q$, 'bad_outcome', 'unknown outcomes are refused');
commit;
-- Rate limit: 20 questions an hour per person.
insert into public.assistant_usage (tenant_id, user_id, outcome)
select '00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000004', 'ok' from generate_series(1, 19);
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000004"}', true);
select tst.expect_hint($q$select public.assistant_begin('00000000-0000-0000-0000-00000000000a')$q$, 'assistant_limit', 'the 21st question in an hour is refused');
do $$ begin
  perform tst.eq((select count(*) from public.assistant_usage where user_id <> auth.uid()), 0, 'a manager sees only their own questions');
end $$;
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
do $$ declare v uuid; begin
  perform tst.eq((select count(*) from public.assistant_usage where user_id = 'a0000000-0000-0000-0000-000000000004'), 20, 'the owner sees the business''s usage');
  v := public.assistant_begin('00000000-0000-0000-0000-00000000000a');
  perform tst.eq((v is not null)::text, 'true', 'the limit is per person: the owner can still ask');
end $$;
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"b0000000-0000-0000-0000-000000000001"}', true);
select tst.expect_hint($q$select public.assistant_begin('00000000-0000-0000-0000-00000000000a')$q$, 'forbidden', 'another business''s owner cannot use this assistant');
do $$ begin
  perform tst.eq((select count(*) from public.assistant_usage), 0, 'another business sees none of this usage');
end $$;
commit;
select public.sync_tenant_state('00000000-0000-0000-0000-00000000000a', 'active', 'starter', '{qr_ordering,pos,orders,menu,tables,basic_reports}', '{}');
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
select tst.expect_hint($q$select public.assistant_begin('00000000-0000-0000-0000-00000000000a')$q$, 'forbidden', 'no assistant without the ai_assistant feature (owners too)');
select tst.expect_hint($q$select public.set_assistant_enabled('00000000-0000-0000-0000-00000000000a', true)$q$, 'not_in_plan', 'the switch needs the feature');
commit;
select public.sync_tenant_state('00000000-0000-0000-0000-00000000000a', 'active', 'starter', '{qr_ordering,pos,orders,menu,tables,basic_reports,kitchen_display,inventory,recipes,suppliers,expenses,crm,loyalty,whatsapp,advanced_reports,staff_management,multi_branch}', '{}');

\echo '--- phase 10: support decisions'
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000004"}', true);
select tst.expect_hint($q$select public.record_support_decision('00000000-0000-0000-0000-00000000000a', gen_random_uuid(), 'approved')$q$, 'forbidden', 'a manager cannot decide on support access');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"b0000000-0000-0000-0000-000000000001"}', true);
select tst.expect_hint($q$select public.record_support_decision('00000000-0000-0000-0000-00000000000a', gen_random_uuid(), 'approved')$q$, 'forbidden', 'another business''s owner cannot decide');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
select tst.expect_hint($q$select public.record_support_decision('00000000-0000-0000-0000-00000000000a', gen_random_uuid(), 'maybe')$q$, 'bad_decision', 'only known decisions are recorded');
select public.record_support_decision('00000000-0000-0000-0000-00000000000a', 'cccccccc-0000-0000-0000-000000000001', 'approved');
commit;
do $$ begin
  perform tst.eq((select count(*) from public.audit_logs where action = 'support.access_approved' and entity_id = 'cccccccc-0000-0000-0000-000000000001'
                    and actor_id = 'a0000000-0000-0000-0000-000000000001'), 1, 'the owner''s decision is in the business audit log');
end $$;

-- -----------------------------------------------------------------------------
-- Cashfree gateway (one Cashfree account per business)
-- -----------------------------------------------------------------------------
\echo '--- cashfree gateway'
create function tst.eq(p_actual boolean, p_expected boolean, p_label text) returns void language plpgsql as $$
begin perform tst.eq(p_actual::text, p_expected::text, p_label); end $$;
create function tst.cf_order(p_key text) returns uuid language sql stable as $$
  select id from public.orders where idempotency_key = p_key $$;
create function tst.cf_pay(p_key text) returns public.payments language sql stable as $$
  select p.* from public.payments p join public.orders o on o.id = p.order_id
   where o.idempotency_key = p_key and p.provider = 'cashfree' order by (p.status = 'failed'), p.created_at desc limit 1 $$;
grant execute on function tst.cf_order(text) to service_role, authenticated;
grant execute on function tst.cf_pay(text) to service_role, authenticated;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000003"}', true);
select tst.expect_error($q$insert into public.payment_settings (tenant_id, cashfree_enabled) values ('00000000-0000-0000-0000-00000000000a', true)
  on conflict (tenant_id) do update set cashfree_enabled = true$q$, '42501', 'cashier cannot switch online payments on');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
select tst.expect_error($q$update public.payment_settings set cashfree_enabled = true where tenant_id = '00000000-0000-0000-0000-00000000000a'$q$,
  '23514', 'online payments cannot be switched on before the credentials were tested');
select tst.expect_error($q$update public.payment_settings set cashfree_app_id = 'TEST123456', cashfree_verified_at = now()
  where tenant_id = '00000000-0000-0000-0000-00000000000a'$q$, '42501', 'staff cannot mark credentials as tested themselves');
select tst.expect_error($q$select public.set_cashfree_credentials('00000000-0000-0000-0000-00000000000a', 'TEST123456', 'sandbox',
  'a0000000-0000-0000-0000-000000000001')$q$, '42501', 'only the server records tested credentials');
commit;

begin;
set local role service_role;
select public.set_cashfree_credentials('00000000-0000-0000-0000-00000000000a', 'TEST1234567890', 'sandbox', 'a0000000-0000-0000-0000-000000000001');
select public.create_qr_order('00000000-0000-0000-0000-00000000000a', 'tok_bbbbbbbbbbbbbbbbbbbbbb', 'cf-test-key-0000000000001', tst.qr_order(1), tst.qr_items(1));
select public.create_qr_order('00000000-0000-0000-0000-00000000000a', 'tok_bbbbbbbbbbbbbbbbbbbbbb', 'cf-test-key-0000000000002', tst.qr_order(1), tst.qr_items(1));
select public.create_qr_order('00000000-0000-0000-0000-00000000000a', 'tok_bbbbbbbbbbbbbbbbbbbbbb', 'cf-test-key-0000000000003', tst.qr_order(1), tst.qr_items(1));
select public.create_qr_order('00000000-0000-0000-0000-00000000000a', 'tok_bbbbbbbbbbbbbbbbbbbbbb', 'cf-test-key-0000000000004', tst.qr_order(1), tst.qr_items(1));
select tst.expect_hint($q$select public.start_gateway_payment('00000000-0000-0000-0000-00000000000a',
  tst.cf_order('cf-test-key-0000000000001'), 'cf-test-key-0000000000001')$q$, 'gateway_disabled', 'no online payment while Cashfree is off');
commit;
do $$ begin
  perform tst.eq((select count(*) from public.audit_logs where entity_type = 'payment_settings'
                   and actor_id = 'a0000000-0000-0000-0000-000000000001' and after_data->>'cashfree_app_id' = 'TEST1234567890'), 1,
                 'saving Cashfree credentials is audited against the staff member');
end $$;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
update public.payment_settings set cashfree_enabled = true where tenant_id = '00000000-0000-0000-0000-00000000000a';
select tst.expect_error($q$select public.start_gateway_payment('00000000-0000-0000-0000-00000000000a',
  tst.cf_order('cf-test-key-0000000000001'), 'cf-test-key-0000000000001')$q$, '42501', 'staff sessions cannot start gateway payments directly');
select tst.expect_error($q$select public.apply_gateway_result('00000000-0000-0000-0000-00000000000a', 'x', 'paid', 1, 'INR', null, null,
  'provider_fetch', null, '{}')$q$, '42501', 'no one but the server can record a gateway result');
commit;

begin;
set local role service_role;
select tst.expect_error($q$select public.start_gateway_payment('00000000-0000-0000-0000-00000000000a',
  tst.cf_order('cf-test-key-0000000000001'), 'wrong-key-00000000000000000')$q$, 'P0002', 'gateway payment needs the order''s secret key');
do $$
declare a jsonb; b jsonb; c jsonb;
begin
  a := public.start_gateway_payment('00000000-0000-0000-0000-00000000000a', tst.cf_order('cf-test-key-0000000000001'), 'cf-test-key-0000000000001');
  perform tst.eq((a->>'amount_minor')::numeric, (select total_minor from public.orders where id = tst.cf_order('cf-test-key-0000000000001')),
                 'attempt is priced from the order in the database');
  perform tst.eq(a->>'environment', 'sandbox', 'attempt remembers the Cashfree environment');
  perform tst.eq(a->>'provider_order_id' ~ '^cafeos_[0-9a-f]{32}$', true, 'Cashfree order id is safe and unique');
  -- no checkout session yet: a second tap replaces the attempt
  b := public.start_gateway_payment('00000000-0000-0000-0000-00000000000a', tst.cf_order('cf-test-key-0000000000001'), 'cf-test-key-0000000000001');
  perform tst.eq((b->>'payment_id') <> (a->>'payment_id'), true, 'an attempt without a session is replaced');
  perform tst.eq((select status::text from public.payments where id = (a->>'payment_id')::uuid), 'failed', 'replaced attempt is closed');
  perform public.attach_gateway_session('00000000-0000-0000-0000-00000000000a', (b->>'payment_id')::uuid, 'session_abc',
                                        now() + interval '30 minutes', 'cf_123');
  c := public.start_gateway_payment('00000000-0000-0000-0000-00000000000a', tst.cf_order('cf-test-key-0000000000001'), 'cf-test-key-0000000000001');
  perform tst.eq(c->>'payment_id', b->>'payment_id', 'a live attempt is reused (no duplicate Cashfree orders)');
  perform tst.eq(c->>'checkout_session', 'session_abc', 'reused attempt returns its checkout session');
end $$;
select tst.expect_error($q$select public.apply_gateway_result('00000000-0000-0000-0000-00000000000a',
  (tst.cf_pay('cf-test-key-0000000000001')).provider_order_id, 'paid', 1, 'INR', 'p1', 'upi', 'browser', null, '{}')$q$,
  '22023', 'a browser redirect is not an accepted source of proof');
select tst.expect_error($q$update public.payments set status = 'captured', verified_at = now(), verification_source = 'manual'
  where provider = 'cashfree' and status = 'created'$q$, '23514', 'a Cashfree payment cannot be captured by hand');
do $$
declare r jsonb; o public.orders; p public.payments;
begin
  p := tst.cf_pay('cf-test-key-0000000000001');
  r := public.apply_gateway_result('00000000-0000-0000-0000-00000000000a', p.provider_order_id, 'pending', null, null, null, null,
                                   'provider_fetch', null, '{}');
  perform tst.eq(r->>'result', 'pending', 'pending result changes nothing');
  r := public.apply_gateway_result('00000000-0000-0000-0000-00000000000a', p.provider_order_id, 'paid', p.amount_minor, 'INR',
                                   'cfpay_1', 'upi', 'provider_fetch', null, '{"order_status":"PAID"}');
  perform tst.eq(r->>'result', 'captured', 'verified payment is captured');
  select * into o from public.orders where id = p.order_id;
  perform tst.eq(o.payment_status::text, 'paid', 'order is paid');
  perform tst.eq(o.status::text, 'confirmed', 'paid QR order is confirmed and goes to the kitchen');
  r := public.apply_gateway_result('00000000-0000-0000-0000-00000000000a', p.provider_order_id, 'paid', p.amount_minor, 'INR',
                                   'cfpay_1', 'upi', 'webhook', null, '{}');
  perform tst.eq(r->>'result', 'already', 'a repeated webhook is a no-op');
  perform tst.eq((select count(*) from public.audit_logs where action = 'order.payment_captured' and entity_id = o.id::text), 1,
                 'capture audited once');
  perform tst.eq((select method::text from public.payments where id = p.id), 'upi', 'payment method taken from Cashfree');
end $$;
select tst.expect_hint($q$select public.start_gateway_payment('00000000-0000-0000-0000-00000000000a',
  tst.cf_order('cf-test-key-0000000000001'), 'cf-test-key-0000000000001')$q$, 'not_payable', 'a paid order cannot be paid again');

commit;
do $$ begin
  perform tst.eq((select count(*) from public.kitchen_tickets where order_id = tst.cf_order('cf-test-key-0000000000001')), 1,
                 'paid online order reaches the kitchen');
end $$;
begin;
set local role service_role;
-- wrong amount reported: never marks the order paid
do $$
declare a jsonb; r jsonb;
begin
  a := public.start_gateway_payment('00000000-0000-0000-0000-00000000000a', tst.cf_order('cf-test-key-0000000000002'), 'cf-test-key-0000000000002');
  r := public.apply_gateway_result('00000000-0000-0000-0000-00000000000a', a->>'provider_order_id', 'paid', 100, 'INR',
                                   'cfpay_2', 'card', 'provider_fetch', null, '{}');
  perform tst.eq(r->>'result', 'mismatch', 'amount mismatch detected');
  perform tst.eq((select payment_status::text from public.orders where id = tst.cf_order('cf-test-key-0000000000002')), 'unpaid',
                 'mismatched amount does not pay the order');
  perform tst.eq((select count(*) from public.audit_logs where action = 'payment.amount_mismatch'), 1, 'mismatch audited');
end $$;

-- failed / abandoned
do $$
declare a jsonb; r jsonb;
begin
  a := public.start_gateway_payment('00000000-0000-0000-0000-00000000000a', tst.cf_order('cf-test-key-0000000000003'), 'cf-test-key-0000000000003');
  r := public.apply_gateway_result('00000000-0000-0000-0000-00000000000a', a->>'provider_order_id', 'failed', null, null, null, null,
                                   'provider_fetch', 'USER_DROPPED', '{}');
  perform tst.eq((select status::text from public.payments where id = (a->>'payment_id')::uuid), 'failed', 'dropped payment is failed');
  perform tst.eq((select payment_status::text from public.orders where id = tst.cf_order('cf-test-key-0000000000003')), 'unpaid',
                 'customer can still pay after a failed attempt');
  a := public.start_gateway_payment('00000000-0000-0000-0000-00000000000a', tst.cf_order('cf-test-key-0000000000003'), 'cf-test-key-0000000000003');
  perform public.abandon_gateway_payment('00000000-0000-0000-0000-00000000000a', (a->>'payment_id')::uuid, 'Cashfree said no');
  perform tst.eq((select failure_code from public.payments where id = (a->>'payment_id')::uuid), 'create_failed', 'create failure recorded');
end $$;
-- order 4: online attempt started, then paid in cash; late gateway money is kept and flagged
select public.start_gateway_payment('00000000-0000-0000-0000-00000000000a', tst.cf_order('cf-test-key-0000000000004'), 'cf-test-key-0000000000004');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000003"}', true);
select public.record_order_payment(tst.cf_order('cf-test-key-0000000000004'), 'cash');
commit;
begin;
set local role service_role;
do $$
declare p public.payments; r jsonb;
begin
  p := tst.cf_pay('cf-test-key-0000000000004');
  r := public.apply_gateway_result('00000000-0000-0000-0000-00000000000a', p.provider_order_id, 'paid', p.amount_minor, 'INR',
                                   'cfpay_4', 'upi', 'webhook', null, '{}');
  perform tst.eq((r->>'needs_refund')::boolean, true, 'double payment is flagged for a refund');
  perform tst.eq((select status::text from public.payments where id = p.id), 'captured', 'late gateway money is still recorded');
  perform tst.eq((select count(*) from public.audit_logs where action = 'payment.needs_refund' and entity_id = p.id::text), 1,
                 'double payment audited');
end $$;
commit;

-- refunds
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000003"}', true);
select tst.expect_hint($q$select public.request_gateway_refund((tst.cf_pay('cf-test-key-0000000000001')).id, 100, 'Customer asked', 'refund-key-000000000001')$q$,
  'forbidden', 'a cashier without payments.refund cannot refund');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"b0000000-0000-0000-0000-000000000001"}', true);
select tst.expect_error($q$select public.request_gateway_refund((select id from public.payments where provider_payment_id = 'cfpay_1'), 100,
  'Customer asked', 'refund-key-000000000001')$q$, 'P0002', 'another business cannot even see the payment to refund');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
select tst.expect_hint($q$select public.request_gateway_refund((tst.cf_pay('cf-test-key-0000000000002')).id, 100, 'Customer asked', 'refund-key-000000000009')$q$,
  'not_refundable', 'a payment that was not captured cannot be refunded');
select tst.expect_hint($q$select public.request_gateway_refund((tst.cf_pay('cf-test-key-0000000000001')).id, 0, 'Customer asked', 'refund-key-000000000001')$q$,
  'bad_amount', 'refund amount must be positive');
select tst.expect_hint($q$select public.request_gateway_refund((tst.cf_pay('cf-test-key-0000000000001')).id, 100, ' ', 'refund-key-000000000001')$q$,
  'bad_reason', 'refund needs a reason');
select public.request_gateway_refund((tst.cf_pay('cf-test-key-0000000000001')).id, 100, 'Cold coffee', 'refund-key-000000000001');
select public.request_gateway_refund((tst.cf_pay('cf-test-key-0000000000001')).id, 100, 'Cold coffee', 'refund-key-000000000001');
select tst.expect_error($q$select public.request_gateway_refund((tst.cf_pay('cf-test-key-0000000000001')).id,
  (tst.cf_pay('cf-test-key-0000000000001')).amount_minor, 'Everything', 'refund-key-000000000002')$q$,
  '23514', 'refunds can never add up to more than the payment');
commit;
do $$ begin
  perform tst.eq((select count(*) from public.refunds where idempotency_key = 'staff:refund-key-000000000001'), 1, 'refund request is idempotent');
end $$;
begin;
set local role service_role;
do $$
declare p public.payments; rid uuid; r jsonb;
begin
  p := tst.cf_pay('cf-test-key-0000000000001');
  select id into rid from public.refunds where idempotency_key = 'staff:refund-key-000000000001';
  r := public.set_refund_result('00000000-0000-0000-0000-00000000000a', rid, 'processing', 'cfr_1', null);
  r := public.set_refund_result('00000000-0000-0000-0000-00000000000a', rid, 'processed', 'cfr_1', null);
  perform tst.eq((select status::text from public.payments where id = p.id), 'partially_refunded', 'partial refund recorded on the payment');
  perform tst.eq((select refunded_minor from public.payments where id = p.id), 100, 'refunded amount tracked');
  perform tst.eq((select payment_status::text from public.orders where id = p.order_id), 'partially_refunded', 'order shows the partial refund');
  r := public.set_refund_result('00000000-0000-0000-0000-00000000000a', rid, 'processed', 'cfr_1', null);
  perform tst.eq(r->>'result', 'already', 'repeated refund webhook is a no-op');
  perform tst.eq((select refunded_minor from public.payments where id = p.id), 100, 'refund not counted twice');
end $$;
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
select public.request_gateway_refund((tst.cf_pay('cf-test-key-0000000000001')).id, (tst.cf_pay('cf-test-key-0000000000001')).amount_minor - 100,
  'Rest of the order', 'refund-key-000000000003');
commit;
begin;
set local role service_role;
do $$
declare p public.payments; rid uuid;
begin
  p := tst.cf_pay('cf-test-key-0000000000001');
  select id into rid from public.refunds where idempotency_key = 'staff:refund-key-000000000003';
  perform public.set_refund_result('00000000-0000-0000-0000-00000000000a', rid, 'processed', 'cfr_2', null);
  perform tst.eq((select status::text from public.payments where id = p.id), 'refunded', 'fully refunded payment');
  perform tst.eq((select payment_status::text from public.orders where id = p.order_id), 'refunded', 'order fully refunded');
  perform tst.eq((select count(*) from public.audit_logs where action = 'payment.refunded'), 2, 'refunds audited');
end $$;
commit;
begin;
set local role service_role;
select public.clear_cashfree_credentials('00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000001');
do $$ begin
  perform tst.eq((select cashfree_enabled from public.payment_settings where tenant_id = '00000000-0000-0000-0000-00000000000a'), false,
                 'removing credentials switches online payments off');
end $$;
commit;

-- -----------------------------------------------------------------------------
-- Razorpay gateway (one gateway at a time)
-- -----------------------------------------------------------------------------
\echo '--- razorpay gateway'
create function tst.rz_pay(p_key text) returns public.payments language sql stable as $$
  select p.* from public.payments p join public.orders o on o.id = p.order_id
   where o.idempotency_key = p_key and p.provider = 'razorpay' order by (p.status = 'failed'), p.created_at desc limit 1 $$;
grant execute on function tst.rz_pay(text) to service_role, authenticated;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
select tst.expect_error($q$update public.payment_settings set razorpay_enabled = true where tenant_id = '00000000-0000-0000-0000-00000000000a'$q$,
  '23514', 'Razorpay cannot be switched on before the keys were tested');
select tst.expect_error($q$update public.payment_settings set razorpay_key_id = 'rzp_test_AbCdEf123456', razorpay_verified_at = now()
  where tenant_id = '00000000-0000-0000-0000-00000000000a'$q$, '42501', 'staff cannot mark Razorpay keys as tested themselves');
select tst.expect_error($q$select public.set_razorpay_credentials('00000000-0000-0000-0000-00000000000a', 'rzp_test_AbCdEf123456',
  'a0000000-0000-0000-0000-000000000001')$q$, '42501', 'only the server records tested Razorpay keys');
commit;

begin;
set local role service_role;
select tst.expect_error($q$select public.set_razorpay_credentials('00000000-0000-0000-0000-00000000000a', 'not-a-key',
  'a0000000-0000-0000-0000-000000000001')$q$, '23514', 'a malformed Razorpay key id is refused');
select public.set_razorpay_credentials('00000000-0000-0000-0000-00000000000a', 'rzp_test_AbCdEf123456', 'a0000000-0000-0000-0000-000000000001');
select public.set_cashfree_credentials('00000000-0000-0000-0000-00000000000a', 'TEST1234567890', 'sandbox', 'a0000000-0000-0000-0000-000000000001');
select public.create_qr_order('00000000-0000-0000-0000-00000000000a', 'tok_bbbbbbbbbbbbbbbbbbbbbb', 'rz-test-key-0000000000001', tst.qr_order(1), tst.qr_items(1));
select public.create_qr_order('00000000-0000-0000-0000-00000000000a', 'tok_bbbbbbbbbbbbbbbbbbbbbb', 'rz-test-key-0000000000002', tst.qr_order(1), tst.qr_items(1));
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
update public.payment_settings set cashfree_enabled = true where tenant_id = '00000000-0000-0000-0000-00000000000a';
select tst.expect_error($q$update public.payment_settings set razorpay_enabled = true where tenant_id = '00000000-0000-0000-0000-00000000000a'$q$,
  '23514', 'only one online gateway can be on at a time');
commit;

begin;
set local role service_role;
do $$
declare a jsonb; b jsonb; c jsonb;
begin
  -- Cashfree is on: the attempt goes to Cashfree
  a := public.start_gateway_payment('00000000-0000-0000-0000-00000000000a', tst.cf_order('rz-test-key-0000000000001'), 'rz-test-key-0000000000001');
  perform tst.eq(a->>'provider', 'cashfree', 'the enabled gateway takes the payment');
  perform public.attach_gateway_session('00000000-0000-0000-0000-00000000000a', (a->>'payment_id')::uuid, 'session_cf',
                                        now() + interval '30 minutes', 'cf_999');
  -- the business switches to Razorpay
  update public.payment_settings set cashfree_enabled = false, razorpay_enabled = true where tenant_id = '00000000-0000-0000-0000-00000000000a';
  b := public.start_gateway_payment('00000000-0000-0000-0000-00000000000a', tst.cf_order('rz-test-key-0000000000001'), 'rz-test-key-0000000000001');
  perform tst.eq(b->>'provider', 'razorpay', 'after switching, attempts go to Razorpay');
  perform tst.eq(b->>'key_id', 'rzp_test_AbCdEf123456', 'the checkout gets the public Key ID');
  perform tst.eq(b->>'environment', 'sandbox', 'a test key is the sandbox');
  perform tst.eq((select failure_code from public.payments where id = (a->>'payment_id')::uuid), 'superseded',
                 'the open Cashfree attempt is closed when switching');
  perform tst.eq((b->>'amount_minor')::numeric, (select total_minor from public.orders where id = tst.cf_order('rz-test-key-0000000000001')),
                 'Razorpay attempt is priced from the order in the database');
  perform public.attach_gateway_session('00000000-0000-0000-0000-00000000000a', (b->>'payment_id')::uuid, 'order_RZP000000001',
                                        now() + interval '30 minutes', 'order_RZP000000001');
  perform tst.eq((select provider_ref from public.payments where id = (b->>'payment_id')::uuid), 'order_RZP000000001',
                 'the Razorpay order id is kept for webhooks');
  c := public.start_gateway_payment('00000000-0000-0000-0000-00000000000a', tst.cf_order('rz-test-key-0000000000001'), 'rz-test-key-0000000000001');
  perform tst.eq(c->>'payment_id', b->>'payment_id', 'a live Razorpay attempt is reused');
  perform tst.eq(c->>'checkout_session', 'order_RZP000000001', 'reused attempt returns its Razorpay order');
end $$;
select tst.expect_error($q$update public.payments set status = 'captured', verified_at = now(), verification_source = 'manual'
  where provider = 'razorpay' and status = 'created'$q$, '23514', 'a Razorpay payment cannot be captured by hand');
do $$
declare r jsonb; p public.payments;
begin
  p := tst.rz_pay('rz-test-key-0000000000001');
  r := public.apply_gateway_result('00000000-0000-0000-0000-00000000000a', p.provider_order_id, 'paid', p.amount_minor, 'INR',
                                   'pay_RZP000000001', 'card', 'provider_fetch', null, '{}');
  perform tst.eq(r->>'result', 'captured', 'verified Razorpay payment is captured');
  perform tst.eq((select payment_status::text from public.orders where id = p.order_id), 'paid', 'order paid through Razorpay');
  perform tst.eq((select count(*) from public.audit_logs where action = 'order.payment_captured' and after_data->>'provider' = 'razorpay'), 1,
                 'capture audited with the provider');
  r := public.apply_gateway_result('00000000-0000-0000-0000-00000000000a', p.provider_order_id, 'paid', p.amount_minor, 'INR',
                                   'pay_RZP000000001', 'card', 'webhook', null, '{}');
  perform tst.eq(r->>'result', 'already', 'a repeated Razorpay webhook is a no-op');
  -- wrong amount on another order
  p := null;
  r := public.start_gateway_payment('00000000-0000-0000-0000-00000000000a', tst.cf_order('rz-test-key-0000000000002'), 'rz-test-key-0000000000002');
  r := public.apply_gateway_result('00000000-0000-0000-0000-00000000000a', r->>'provider_order_id', 'paid', 100, 'INR',
                                   'pay_RZP000000002', 'upi', 'provider_fetch', null, '{}');
  perform tst.eq(r->>'result', 'mismatch', 'Razorpay amount mismatch detected');
  perform tst.eq((select payment_status::text from public.orders where id = tst.cf_order('rz-test-key-0000000000002')), 'unpaid',
                 'a mismatched Razorpay amount does not pay the order');
end $$;
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001"}', true);
do $$
declare r jsonb;
begin
  r := public.request_gateway_refund((tst.rz_pay('rz-test-key-0000000000001')).id, 100, 'Wrong item', 'refund-key-rz0000000001');
  perform tst.eq(r->>'provider', 'razorpay', 'refund names its gateway');
  perform tst.eq(r->>'provider_payment_id', 'pay_RZP000000001', 'refund carries the Razorpay payment id');
end $$;
commit;
begin;
set local role service_role;
select public.clear_razorpay_credentials('00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000001');
select public.clear_cashfree_credentials('00000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000001');
do $$ begin
  perform tst.eq((select razorpay_enabled from public.payment_settings where tenant_id = '00000000-0000-0000-0000-00000000000a'), false,
                 'removing Razorpay keys switches it off');
end $$;
commit;

\echo 'tenant suite: OK'
