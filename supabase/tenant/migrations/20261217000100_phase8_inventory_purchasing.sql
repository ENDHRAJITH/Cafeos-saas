-- =============================================================================
-- Phase 8: inventory, recipes, suppliers, purchasing, expenses (app paths)
--
-- The tables, the stock ledger and the order deduction hook exist since 0005.
-- This migration adds the staff write paths that must be atomic: stock
-- adjustments / counts, recipe versions, purchase orders (draft → approval →
-- receipt) and goods receipts. Staff can no longer write those tables
-- directly; everything goes through the functions below, which re-check the
-- permission and branch access and write the stock ledger.
-- =============================================================================

-- Direct writes would bypass the ledger: reads stay with RLS, writes go through functions.
revoke insert, update, delete on public.stock_adjustments, public.stock_adjustment_items,
  public.purchase_orders, public.purchase_order_items, public.goods_receipts, public.goods_receipt_items,
  public.recipes, public.recipe_ingredients, public.stock_batches
  from authenticated, anon;

-- -----------------------------------------------------------------------------
-- Helpers
-- -----------------------------------------------------------------------------
create or replace function app.require(p_ok boolean, p_message text, p_hint text default null)
returns void language plpgsql as $$
begin
  if not p_ok then
    raise exception '%', p_message using errcode = '42501', hint = coalesce(p_hint, 'not_allowed');
  end if;
end $$;

create or replace function app.bad_input(p_message text, p_hint text) returns void
language plpgsql as $$
begin
  raise exception '%', p_message using errcode = 'check_violation', hint = p_hint;
end $$;

-- Next document number per tenant and prefix (PO-0001, GRN-0001, ADJ-0001).
create or replace function app.next_doc_number(p_tenant uuid, p_prefix text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_n integer;
begin
  perform pg_advisory_xact_lock(hashtext(p_tenant::text || ':' || p_prefix));
  if p_prefix = 'PO' then
    select coalesce(max(nullif(regexp_replace(po_number, '\D', '', 'g'), '')::int), 0) + 1 into v_n
      from public.purchase_orders where tenant_id = p_tenant;
  elsif p_prefix = 'GRN' then
    select coalesce(max(nullif(regexp_replace(receipt_number, '\D', '', 'g'), '')::int), 0) + 1 into v_n
      from public.goods_receipts where tenant_id = p_tenant;
  else
    raise exception 'unknown document prefix %', p_prefix;
  end if;
  return p_prefix || '-' || lpad(v_n::text, 4, '0');
end $$;

-- The unit must be usable for the ingredient (same dimension as its stock unit).
create or replace function app.check_unit(p_ingredient uuid, p_unit uuid) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_a public.unit_dimension; v_b public.unit_dimension; v_tenant uuid;
begin
  select u.dimension, i.tenant_id into v_a, v_tenant from public.ingredients i join public.units u on u.id = i.unit_id where i.id = p_ingredient;
  select dimension into v_b from public.units where id = p_unit and (tenant_id is null or tenant_id = v_tenant);
  if v_b is null or v_a is distinct from v_b then
    perform app.bad_input('That unit can''t be used for this ingredient', 'unit_mismatch');
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- Stock adjustments, wastage and stock counts
--   p_kind: stock_count (quantities are what was counted), wastage, damage,
--           expiry (quantities are what was lost), correction (signed change)
--   p_items: [{ "ingredient_id", "quantity", "reason" }]
-- -----------------------------------------------------------------------------
create or replace function public.post_stock_adjustment(
  p_tenant uuid, p_branch uuid, p_kind text, p_notes text, p_items jsonb
) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid; r record; v_delta numeric; v_current numeric; v_count int := 0;
begin
  perform app.require(app.can_write(p_tenant, 'inventory.manage') and app.has_branch_access(p_tenant, p_branch),
                      'not allowed');
  if not exists (select 1 from public.branches where id = p_branch and tenant_id = p_tenant and deleted_at is null) then
    perform app.bad_input('Unknown branch', 'bad_branch');
  end if;
  if p_kind not in ('stock_count', 'wastage', 'damage', 'correction', 'expiry') then
    perform app.bad_input('Unknown adjustment type', 'bad_kind');
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 300 then
    perform app.bad_input('Add at least one item', 'no_items');
  end if;
  if (select count(distinct x->>'ingredient_id') from jsonb_array_elements(p_items) x) <> jsonb_array_length(p_items) then
    perform app.bad_input('Each ingredient can appear once', 'duplicate_item');
  end if;

  insert into public.stock_adjustments (tenant_id, branch_id, kind, status, notes, created_by, posted_by, posted_at)
  values (p_tenant, p_branch, p_kind, 'posted', nullif(btrim(coalesce(p_notes, '')), ''), auth.uid(), auth.uid(), now())
  returning id into v_id;

  for r in
    select i.id as ingredient_id, (x->>'quantity')::numeric as qty, nullif(btrim(coalesce(x->>'reason', '')), '') as reason
      from jsonb_array_elements(p_items) x
      left join public.ingredients i on i.id = (x->>'ingredient_id')::uuid and i.tenant_id = p_tenant and i.deleted_at is null
  loop
    if r.ingredient_id is null then perform app.bad_input('Unknown ingredient', 'bad_ingredient'); end if;
    if r.qty is null or abs(r.qty) > 1e9 then perform app.bad_input('Enter a quantity', 'bad_quantity'); end if;

    if p_kind = 'stock_count' then
      if r.qty < 0 then perform app.bad_input('Counted stock can''t be negative', 'bad_quantity'); end if;
      select quantity into v_current from public.ingredient_stock where branch_id = p_branch and ingredient_id = r.ingredient_id for update;
      v_delta := round(r.qty - coalesce(v_current, 0), 4);
    elsif p_kind = 'correction' then
      v_delta := round(r.qty, 4);
    else
      if r.qty <= 0 then perform app.bad_input('Enter the quantity lost', 'bad_quantity'); end if;
      -- You can't lose more than you have (a typo like 999 would wreck the stock value).
      select quantity into v_current from public.ingredient_stock where branch_id = p_branch and ingredient_id = r.ingredient_id for update;
      if round(r.qty, 4) > greatest(coalesce(v_current, 0), 0) then
        perform app.bad_input('More than the stock on hand: count the stock first or use a correction', 'exceeds_stock');
      end if;
      v_delta := -round(r.qty, 4);
    end if;
    continue when v_delta = 0;

    insert into public.stock_adjustment_items (tenant_id, adjustment_id, ingredient_id, quantity_delta, reason)
    values (p_tenant, v_id, r.ingredient_id, v_delta, r.reason);
    insert into public.stock_movements (tenant_id, branch_id, ingredient_id, movement_type, quantity, unit_cost_minor,
                                        reference_type, reference_id, reason, created_by)
    select p_tenant, p_branch, r.ingredient_id,
           case when p_kind in ('wastage', 'damage', 'expiry') then 'wastage' else 'adjustment' end::public.stock_movement_type,
           v_delta, i.last_cost_minor, 'stock_adjustment', v_id, coalesce(r.reason, p_kind), auth.uid()
      from public.ingredients i where i.id = r.ingredient_id;
    v_count := v_count + 1;
  end loop;

  if v_count = 0 then
    perform app.bad_input('Nothing changed: the counted stock matches', 'no_change');
  end if;
  return v_id;
end $$;

-- -----------------------------------------------------------------------------
-- Recipes: saving creates a new version; the previous one stays as history.
--   p_items: [{ "ingredient_id", "quantity", "unit_id", "wastage_bps" }]  (empty = remove recipe)
-- -----------------------------------------------------------------------------
create or replace function public.save_recipe(
  p_tenant uuid, p_product uuid, p_variant uuid, p_yield numeric, p_notes text, p_items jsonb
) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; v_version int; r record;
begin
  perform app.require(app.can_write(p_tenant, 'recipes.manage'), 'not allowed');
  if not exists (select 1 from public.products where id = p_product and tenant_id = p_tenant and deleted_at is null) then
    perform app.bad_input('Unknown menu item', 'bad_product');
  end if;
  if p_variant is not null and not exists (select 1 from public.product_variants where id = p_variant and product_id = p_product and tenant_id = p_tenant) then
    perform app.bad_input('Unknown size', 'bad_variant');
  end if;
  if p_yield is null or p_yield <= 0 or p_yield > 10000 then perform app.bad_input('Yield must be more than 0', 'bad_yield'); end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 100 then perform app.bad_input('Too many ingredients', 'bad_items'); end if;
  if (select count(distinct x->>'ingredient_id') from jsonb_array_elements(p_items) x) <> jsonb_array_length(p_items) then
    perform app.bad_input('Each ingredient can appear once', 'duplicate_item');
  end if;

  perform pg_advisory_xact_lock(hashtext(p_product::text || coalesce(p_variant::text, '')));
  select coalesce(max(version), 0) + 1 into v_version from public.recipes
   where product_id = p_product and variant_id is not distinct from p_variant;
  update public.recipes set is_current = false
   where product_id = p_product and variant_id is not distinct from p_variant and is_current;

  if jsonb_array_length(p_items) = 0 then
    perform app.write_audit(p_tenant, 'recipe.removed', 'product', p_product::text, null, jsonb_build_object('variant_id', p_variant));
    return null;
  end if;

  insert into public.recipes (tenant_id, product_id, variant_id, version, is_current, yield_qty, notes, created_by)
  values (p_tenant, p_product, p_variant, v_version, true, p_yield, nullif(btrim(coalesce(p_notes, '')), ''), auth.uid())
  returning id into v_id;

  for r in
    select i.id as ingredient_id, (x->>'quantity')::numeric as qty, (x->>'unit_id')::uuid as unit_id,
           coalesce((x->>'wastage_bps')::int, 0) as wastage
      from jsonb_array_elements(p_items) x
      left join public.ingredients i on i.id = (x->>'ingredient_id')::uuid and i.tenant_id = p_tenant and i.deleted_at is null
  loop
    if r.ingredient_id is null then perform app.bad_input('Unknown ingredient', 'bad_ingredient'); end if;
    if r.qty is null or r.qty <= 0 or r.qty > 1e7 then perform app.bad_input('Enter a quantity for every ingredient', 'bad_quantity'); end if;
    perform app.check_unit(r.ingredient_id, r.unit_id);
    insert into public.recipe_ingredients (tenant_id, recipe_id, ingredient_id, quantity, unit_id, wastage_bps)
    values (p_tenant, v_id, r.ingredient_id, round(r.qty, 4), r.unit_id, r.wastage);
  end loop;

  perform app.write_audit(p_tenant, 'recipe.saved', 'product', p_product::text, null,
                          jsonb_build_object('variant_id', p_variant, 'version', v_version, 'ingredients', jsonb_array_length(p_items)));
  return v_id;
end $$;

-- -----------------------------------------------------------------------------
-- Purchase orders
--   p_items: [{ "ingredient_id", "quantity", "unit_id", "unit_cost_minor", "tax_rate_bps" }]
-- Totals are computed here, never taken from the browser.
-- -----------------------------------------------------------------------------
create or replace function public.save_purchase_order(
  p_tenant uuid, p_po uuid, p_branch uuid, p_supplier uuid, p_expected date, p_notes text, p_items jsonb
) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_po public.purchase_orders; v_id uuid; r record; v_sub bigint := 0; v_tax bigint := 0; v_line bigint;
begin
  perform app.require(app.can_write(p_tenant, 'purchases.manage') and app.has_branch_access(p_tenant, p_branch), 'not allowed');
  if not exists (select 1 from public.branches where id = p_branch and tenant_id = p_tenant and deleted_at is null) then
    perform app.bad_input('Unknown branch', 'bad_branch');
  end if;
  if not exists (select 1 from public.suppliers where id = p_supplier and tenant_id = p_tenant and deleted_at is null and is_active) then
    perform app.bad_input('Choose an active supplier', 'bad_supplier');
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 200 then
    perform app.bad_input('Add at least one item', 'no_items');
  end if;
  if (select count(distinct x->>'ingredient_id') from jsonb_array_elements(p_items) x) <> jsonb_array_length(p_items) then
    perform app.bad_input('Each ingredient can appear once', 'duplicate_item');
  end if;

  if p_po is null then
    insert into public.purchase_orders (tenant_id, branch_id, supplier_id, po_number, status, expected_date, notes, created_by)
    values (p_tenant, p_branch, p_supplier, app.next_doc_number(p_tenant, 'PO'), 'draft', p_expected,
            nullif(btrim(coalesce(p_notes, '')), ''), auth.uid())
    returning id into v_id;
  else
    select * into v_po from public.purchase_orders where id = p_po and tenant_id = p_tenant for update;
    if v_po.id is null or not app.has_branch_access(p_tenant, v_po.branch_id) then perform app.bad_input('Unknown purchase order', 'bad_po'); end if;
    if v_po.status <> 'draft' then perform app.bad_input('Only draft purchase orders can be edited', 'po_not_draft'); end if;
    update public.purchase_orders set branch_id = p_branch, supplier_id = p_supplier, expected_date = p_expected,
           notes = nullif(btrim(coalesce(p_notes, '')), '') where id = p_po;
    delete from public.purchase_order_items where purchase_order_id = p_po;
    v_id := p_po;
  end if;

  for r in
    select i.id as ingredient_id, (x->>'quantity')::numeric as qty, (x->>'unit_id')::uuid as unit_id,
           (x->>'unit_cost_minor')::bigint as cost, coalesce((x->>'tax_rate_bps')::int, 0) as tax_bps
      from jsonb_array_elements(p_items) x
      left join public.ingredients i on i.id = (x->>'ingredient_id')::uuid and i.tenant_id = p_tenant and i.deleted_at is null
  loop
    if r.ingredient_id is null then perform app.bad_input('Unknown ingredient', 'bad_ingredient'); end if;
    if r.qty is null or r.qty <= 0 or r.qty > 1e7 then perform app.bad_input('Enter a quantity for every line', 'bad_quantity'); end if;
    if r.cost is null or r.cost < 0 or r.cost > 1e10 then perform app.bad_input('Enter a price for every line', 'bad_cost'); end if;
    if r.tax_bps < 0 or r.tax_bps > 10000 then perform app.bad_input('Tax must be 0–100%', 'bad_tax'); end if;
    perform app.check_unit(r.ingredient_id, r.unit_id);
    insert into public.purchase_order_items (tenant_id, purchase_order_id, ingredient_id, quantity, unit_id, unit_cost_minor, tax_rate_bps)
    values (p_tenant, v_id, r.ingredient_id, round(r.qty, 4), r.unit_id, r.cost, r.tax_bps);
    v_line := round(round(r.qty, 4) * r.cost);
    v_sub := v_sub + v_line;
    v_tax := v_tax + (v_line * r.tax_bps + 5000) / 10000;
  end loop;

  update public.purchase_orders set subtotal_minor = v_sub, tax_minor = v_tax, total_minor = v_sub + v_tax where id = v_id;
  return v_id;
end $$;

-- draft → pending_approval (submit), → approved (approve), → cancelled, received → closed
create or replace function public.set_purchase_order_status(p_po uuid, p_action text, p_reason text default null)
returns public.po_status
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_po public.purchase_orders; v_to public.po_status;
begin
  select * into v_po from public.purchase_orders where id = p_po for update;
  if v_po.id is null or not app.has_permission(v_po.tenant_id, 'purchases.view')
     or not app.has_branch_access(v_po.tenant_id, v_po.branch_id) then
    perform app.bad_input('Unknown purchase order', 'bad_po');
  end if;

  if p_action = 'submit' then
    perform app.require(app.can_write(v_po.tenant_id, 'purchases.manage'), 'not allowed');
    if v_po.status <> 'draft' then perform app.bad_input('Only drafts can be sent for approval', 'bad_transition'); end if;
    v_to := 'pending_approval';
  elsif p_action = 'approve' then
    perform app.require(app.can_write(v_po.tenant_id, 'purchases.approve'), 'You can''t approve purchase orders', 'not_allowed');
    if v_po.status not in ('draft', 'pending_approval') then perform app.bad_input('This purchase order can''t be approved now', 'bad_transition'); end if;
    v_to := 'approved';
  elsif p_action = 'cancel' then
    perform app.require(app.can_write(v_po.tenant_id, 'purchases.manage'), 'not allowed');
    if v_po.status not in ('draft', 'pending_approval', 'approved') then
      perform app.bad_input('Goods were already received; close it instead', 'bad_transition');
    end if;
    if length(btrim(coalesce(p_reason, ''))) < 3 then perform app.bad_input('Give a reason', 'reason_required'); end if;
    v_to := 'cancelled';
  elsif p_action = 'close' then
    perform app.require(app.can_write(v_po.tenant_id, 'purchases.manage'), 'not allowed');
    if v_po.status not in ('partially_received', 'received') then perform app.bad_input('Only received orders can be closed', 'bad_transition'); end if;
    v_to := 'closed';
  else
    perform app.bad_input('Unknown action', 'bad_action');
  end if;

  update public.purchase_orders
     set status = v_to,
         approved_by = case when v_to = 'approved' then auth.uid() else approved_by end,
         approved_at = case when v_to = 'approved' then now() else approved_at end,
         notes = case when v_to = 'cancelled' then concat_ws(E'\n', notes, 'Cancelled: ' || btrim(p_reason)) else notes end
   where id = p_po;
  return v_to;
end $$;

-- -----------------------------------------------------------------------------
-- Goods receipt: stock in. Against an approved PO or a direct purchase.
--   p_items: [{ "po_item_id"?, "ingredient_id", "quantity", "unit_id", "unit_cost_minor", "batch_code"?, "expires_on"? }]
-- unit_cost_minor is per unit_id; the ledger stores cost per stock unit.
-- -----------------------------------------------------------------------------
create or replace function public.receive_goods(
  p_tenant uuid, p_branch uuid, p_supplier uuid, p_po uuid, p_notes text, p_items jsonb
) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_po public.purchase_orders; v_id uuid; r record; v_item uuid; v_batch uuid;
  v_stock_qty numeric; v_unit_cost bigint; v_poi public.purchase_order_items; v_remaining numeric;
begin
  perform app.require(app.can_write(p_tenant, 'purchases.manage') and app.has_branch_access(p_tenant, p_branch), 'not allowed');
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 200 then
    perform app.bad_input('Add at least one item', 'no_items');
  end if;

  if p_po is not null then
    select * into v_po from public.purchase_orders where id = p_po and tenant_id = p_tenant for update;
    if v_po.id is null then perform app.bad_input('Unknown purchase order', 'bad_po'); end if;
    if v_po.status not in ('approved', 'partially_received') then
      perform app.bad_input('Only approved purchase orders can be received', 'po_not_approved');
    end if;
    if v_po.branch_id <> p_branch or v_po.supplier_id <> p_supplier then
      perform app.bad_input('Branch and supplier must match the purchase order', 'po_mismatch');
    end if;
  elsif not exists (select 1 from public.suppliers where id = p_supplier and tenant_id = p_tenant and deleted_at is null) then
    perform app.bad_input('Choose a supplier', 'bad_supplier');
  end if;
  if not exists (select 1 from public.branches where id = p_branch and tenant_id = p_tenant and deleted_at is null) then
    perform app.bad_input('Unknown branch', 'bad_branch');
  end if;

  insert into public.goods_receipts (tenant_id, branch_id, purchase_order_id, supplier_id, receipt_number, status, received_by, notes)
  values (p_tenant, p_branch, p_po, p_supplier, app.next_doc_number(p_tenant, 'GRN'), 'posted', auth.uid(),
          nullif(btrim(coalesce(p_notes, '')), ''))
  returning id into v_id;

  for r in
    select i.id as ingredient_id, i.unit_id as stock_unit, (x->>'po_item_id')::uuid as po_item,
           (x->>'quantity')::numeric as qty, (x->>'unit_id')::uuid as unit_id, (x->>'unit_cost_minor')::bigint as cost,
           nullif(btrim(coalesce(x->>'batch_code', '')), '') as batch_code, nullif(x->>'expires_on', '')::date as expires_on
      from jsonb_array_elements(p_items) x
      left join public.ingredients i on i.id = (x->>'ingredient_id')::uuid and i.tenant_id = p_tenant and i.deleted_at is null
  loop
    if r.ingredient_id is null then perform app.bad_input('Unknown ingredient', 'bad_ingredient'); end if;
    if r.qty is null or r.qty <= 0 or r.qty > 1e7 then perform app.bad_input('Enter the quantity received', 'bad_quantity'); end if;
    if r.cost is null or r.cost < 0 or r.cost > 1e10 then perform app.bad_input('Enter the price', 'bad_cost'); end if;

    if p_po is not null then
      select * into v_poi from public.purchase_order_items
       where id = r.po_item and purchase_order_id = p_po for update;
      if v_poi.id is null or v_poi.ingredient_id <> r.ingredient_id or v_poi.unit_id <> r.unit_id then
        perform app.bad_input('Line doesn''t match the purchase order', 'po_line_mismatch');
      end if;
      v_remaining := v_poi.quantity - v_poi.received_quantity;
      if r.qty > v_remaining then
        perform app.bad_input('More than was ordered (' || trim(to_char(v_remaining, 'FM999999990.####')) || ' left)', 'over_receipt');
      end if;
      update public.purchase_order_items set received_quantity = received_quantity + r.qty where id = v_poi.id;
    elsif r.po_item is not null then
      perform app.bad_input('Line doesn''t match the purchase order', 'po_line_mismatch');
    end if;

    perform app.check_unit(r.ingredient_id, r.unit_id);
    v_stock_qty := round(app.convert_qty(r.qty, r.unit_id, r.stock_unit), 4);
    v_unit_cost := round(r.qty * r.cost / nullif(v_stock_qty, 0));

    insert into public.goods_receipt_items (tenant_id, goods_receipt_id, purchase_order_item_id, ingredient_id, quantity, unit_id,
                                            unit_cost_minor, batch_code, expires_on)
    values (p_tenant, v_id, r.po_item, r.ingredient_id, round(r.qty, 4), r.unit_id, r.cost, r.batch_code, r.expires_on)
    returning id into v_item;
    insert into public.stock_batches (tenant_id, branch_id, ingredient_id, batch_code, quantity_received, quantity_remaining,
                                      unit_cost_minor, expires_on, goods_receipt_item_id)
    values (p_tenant, p_branch, r.ingredient_id, r.batch_code, v_stock_qty, v_stock_qty, coalesce(v_unit_cost, 0), r.expires_on, v_item)
    returning id into v_batch;
    insert into public.stock_movements (tenant_id, branch_id, ingredient_id, batch_id, movement_type, quantity, unit_cost_minor,
                                        reference_type, reference_id, reason, created_by)
    values (p_tenant, p_branch, r.ingredient_id, v_batch, 'purchase_receipt', v_stock_qty, v_unit_cost,
            'goods_receipt', v_item, 'received', auth.uid());
  end loop;

  if p_po is not null then
    update public.purchase_orders
       set status = case when exists (select 1 from public.purchase_order_items where purchase_order_id = p_po and received_quantity < quantity)
                         then 'partially_received' else 'received' end::public.po_status
     where id = p_po;
  end if;
  perform app.write_audit(p_tenant, 'goods.received', 'goods_receipt', v_id::text, null,
                          jsonb_build_object('purchase_order_id', p_po, 'lines', jsonb_array_length(p_items)), p_branch);
  return v_id;
end $$;

-- -----------------------------------------------------------------------------
-- Inventory settings (business_profile columns from 0001)
-- -----------------------------------------------------------------------------
create or replace function public.set_inventory_settings(p_tenant uuid, p_stage public.inventory_deduction_stage, p_allow_negative boolean)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform app.require(app.can_write(p_tenant, 'inventory.manage') and app.has_permission(p_tenant, 'settings.manage'), 'not allowed');
  update public.business_profile set inventory_deduction_stage = p_stage, allow_negative_stock = coalesce(p_allow_negative, true)
   where tenant_id = p_tenant;
end $$;

-- Low stock / reorder list for a branch (current stock at or below the minimum).
create or replace view public.ingredient_stock_levels with (security_invoker = true) as
select i.tenant_id, b.id as branch_id, i.id as ingredient_id, i.name, i.category, i.unit_id, i.min_stock, i.reorder_qty,
       i.last_cost_minor, i.default_supplier_id, i.is_active,
       coalesce(s.quantity, 0) as quantity,
       coalesce(s.quantity, 0) <= i.min_stock as is_low
from public.ingredients i
join public.branches b on b.tenant_id = i.tenant_id and b.deleted_at is null
left join public.ingredient_stock s on s.ingredient_id = i.id and s.branch_id = b.id
where i.deleted_at is null;

-- -----------------------------------------------------------------------------
-- Grants
-- -----------------------------------------------------------------------------
revoke all on function public.post_stock_adjustment(uuid, uuid, text, text, jsonb) from public, anon;
revoke all on function public.save_recipe(uuid, uuid, uuid, numeric, text, jsonb) from public, anon;
revoke all on function public.save_purchase_order(uuid, uuid, uuid, uuid, date, text, jsonb) from public, anon;
revoke all on function public.set_purchase_order_status(uuid, text, text) from public, anon;
revoke all on function public.receive_goods(uuid, uuid, uuid, uuid, text, jsonb) from public, anon;
revoke all on function public.set_inventory_settings(uuid, public.inventory_deduction_stage, boolean) from public, anon;
grant execute on function public.post_stock_adjustment(uuid, uuid, text, text, jsonb) to authenticated;
grant execute on function public.save_recipe(uuid, uuid, uuid, numeric, text, jsonb) to authenticated;
grant execute on function public.save_purchase_order(uuid, uuid, uuid, uuid, date, text, jsonb) to authenticated;
grant execute on function public.set_purchase_order_status(uuid, text, text) to authenticated;
grant execute on function public.receive_goods(uuid, uuid, uuid, uuid, text, jsonb) to authenticated;
grant execute on function public.set_inventory_settings(uuid, public.inventory_deduction_stage, boolean) to authenticated;
revoke all on function app.next_doc_number(uuid, text) from public;
grant select on public.ingredient_stock_levels to authenticated;
