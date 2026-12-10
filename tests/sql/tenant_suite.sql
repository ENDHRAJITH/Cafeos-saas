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

select public.bootstrap_tenant('00000000-0000-0000-0000-00000000000a', 'cafe-a', 'Cafe A', 'starter', '{qr_ordering,inventory}');
select public.bootstrap_tenant('00000000-0000-0000-0000-00000000000b', 'cafe-b', 'Cafe B', 'starter', '{qr_ordering}');
-- idempotent retry
select public.bootstrap_tenant('00000000-0000-0000-0000-00000000000a', 'cafe-a', 'Cafe A', 'starter', '{qr_ordering,inventory}');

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
insert into public.payments (id, tenant_id, branch_id, order_id, method, provider, provider_payment_id, amount_minor,
                             status, verification_source, verified_at, idempotency_key)
select 'ba000000-0000-0000-0000-000000000001', o.tenant_id, o.branch_id, o.id, 'upi', 'razorpay', 'pay_123', 31500,
       'captured', 'signature', now(), 'pay-1'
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
select public.sync_tenant_state('00000000-0000-0000-0000-00000000000a', 'active', 'starter', '{}', '{}');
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

\echo 'tenant suite: OK'
