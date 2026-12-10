-- =============================================================================
-- 0005 Inventory, recipes, suppliers, purchasing
-- =============================================================================

create type public.unit_dimension as enum ('mass', 'volume', 'count', 'length');

-- tenant_id null = system unit available to everyone (g, kg, ml, l, pc ...).
create table public.units (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid references public.tenants(id) on delete cascade,
  code             text not null check (code ~ '^[a-z_]{1,12}$'),
  name             text not null,
  dimension        public.unit_dimension not null,
  factor_to_base   numeric(18,6) not null check (factor_to_base > 0),   -- base: g, ml, pc, mm
  created_at       timestamptz not null default now()
);
create unique index units_code on public.units (coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), code);

create table public.ingredients (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  name             text not null,
  sku              text,
  category         text not null default 'ingredient' check (category in ('ingredient', 'raw_material', 'packaging', 'consumable')),
  unit_id          uuid not null references public.units(id),     -- stock is held in this unit
  min_stock        numeric(18,4) not null default 0 check (min_stock >= 0),
  max_stock        numeric(18,4) check (max_stock is null or max_stock >= min_stock),
  reorder_qty      numeric(18,4),
  last_cost_minor  bigint check (last_cost_minor is null or last_cost_minor >= 0),  -- per stock unit
  is_perishable    boolean not null default false,
  default_supplier_id uuid,
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  deleted_at       timestamptz,
  unique (tenant_id, id)
);
create unique index ingredients_name_live on public.ingredients (tenant_id, lower(name)) where deleted_at is null;
create trigger ingredients_touch before update on public.ingredients
  for each row execute function app.touch_updated_at();

-- Current balance per branch, maintained only by the stock_movements trigger.
create table public.ingredient_stock (
  tenant_id      uuid not null,
  branch_id      uuid not null,
  ingredient_id  uuid not null,
  quantity       numeric(18,4) not null default 0,
  updated_at     timestamptz not null default now(),
  primary key (branch_id, ingredient_id),
  foreign key (tenant_id, branch_id) references public.branches(tenant_id, id) on delete cascade,
  foreign key (tenant_id, ingredient_id) references public.ingredients(tenant_id, id) on delete cascade
);

create table public.stock_batches (
  id                  uuid primary key default gen_random_uuid(),
  tenant_id           uuid not null,
  branch_id           uuid not null,
  ingredient_id       uuid not null,
  batch_code          text,
  quantity_received   numeric(18,4) not null check (quantity_received > 0),
  quantity_remaining  numeric(18,4) not null check (quantity_remaining >= 0),
  unit_cost_minor     bigint not null check (unit_cost_minor >= 0),
  expires_on          date,
  received_at         timestamptz not null default now(),
  goods_receipt_item_id uuid,
  unique (tenant_id, id),
  foreign key (tenant_id, branch_id) references public.branches(tenant_id, id) on delete cascade,
  foreign key (tenant_id, ingredient_id) references public.ingredients(tenant_id, id) on delete cascade
);
create index stock_batches_expiry on public.stock_batches (tenant_id, branch_id, expires_on) where quantity_remaining > 0;

create type public.stock_movement_type as enum (
  'opening', 'purchase_receipt', 'sale_deduction', 'sale_reversal', 'adjustment', 'wastage', 'transfer_in', 'transfer_out'
);

-- Immutable stock ledger. Quantity is signed and expressed in the ingredient's unit.
create table public.stock_movements (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null,
  branch_id       uuid not null,
  ingredient_id   uuid not null,
  batch_id        uuid,
  movement_type   public.stock_movement_type not null,
  quantity        numeric(18,4) not null check (quantity <> 0),
  unit_cost_minor bigint,
  reference_type  text,          -- 'order', 'goods_receipt', 'stock_adjustment', 'transfer'
  reference_id    uuid,
  reason          text,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  check ((movement_type in ('purchase_receipt', 'sale_reversal', 'transfer_in', 'opening') and quantity > 0)
      or (movement_type in ('sale_deduction', 'wastage', 'transfer_out') and quantity < 0)
      or movement_type = 'adjustment'),
  foreign key (tenant_id, branch_id) references public.branches(tenant_id, id),
  foreign key (tenant_id, ingredient_id) references public.ingredients(tenant_id, id),
  foreign key (tenant_id, batch_id) references public.stock_batches(tenant_id, id)
);
-- Idempotency: an order (or receipt line) can deduct/receive each ingredient only once per movement type.
create unique index stock_movements_idempotent on public.stock_movements (reference_type, reference_id, ingredient_id, movement_type)
  where reference_id is not null and movement_type in ('sale_deduction', 'sale_reversal', 'purchase_receipt');
create index stock_movements_ingredient_time on public.stock_movements (tenant_id, ingredient_id, created_at desc);
create trigger stock_movements_append_only before update or delete on public.stock_movements
  for each row execute function app.prevent_mutation();

create or replace function app.apply_stock_movement() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_new_qty numeric;
  v_allow_negative boolean;
begin
  insert into public.ingredient_stock as s (tenant_id, branch_id, ingredient_id, quantity)
  values (new.tenant_id, new.branch_id, new.ingredient_id, new.quantity)
  on conflict (branch_id, ingredient_id)
  do update set quantity = s.quantity + excluded.quantity, updated_at = now()
  returning quantity into v_new_qty;

  if v_new_qty < 0 then
    select allow_negative_stock into v_allow_negative from public.business_profile where tenant_id = new.tenant_id;
    if not coalesce(v_allow_negative, false) then
      raise exception 'insufficient stock for ingredient % (would be %)', new.ingredient_id, v_new_qty
        using errcode = 'check_violation';
    end if;
  end if;

  if new.movement_type = 'purchase_receipt' and new.unit_cost_minor is not null then
    update public.ingredients set last_cost_minor = new.unit_cost_minor where id = new.ingredient_id;
  end if;
  return new;
end $$;
create trigger stock_movements_apply after insert on public.stock_movements
  for each row execute function app.apply_stock_movement();

create table public.stock_adjustments (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null,
  branch_id    uuid not null,
  kind         text not null check (kind in ('stock_count', 'wastage', 'damage', 'correction', 'expiry')),
  status       text not null default 'draft' check (status in ('draft', 'posted', 'voided')),
  notes        text,
  created_by   uuid,
  posted_by    uuid,
  posted_at    timestamptz,
  created_at   timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, branch_id) references public.branches(tenant_id, id)
);

create table public.stock_adjustment_items (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null,
  adjustment_id   uuid not null,
  ingredient_id   uuid not null,
  quantity_delta  numeric(18,4) not null check (quantity_delta <> 0),
  reason          text,
  foreign key (tenant_id, adjustment_id) references public.stock_adjustments(tenant_id, id) on delete cascade,
  foreign key (tenant_id, ingredient_id) references public.ingredients(tenant_id, id)
);

-- -----------------------------------------------------------------------------
-- Recipes (versioned: editing creates a new version; old versions keep history)
-- -----------------------------------------------------------------------------
create table public.recipes (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null,
  product_id   uuid not null,
  variant_id   uuid,
  version      integer not null default 1 check (version > 0),
  is_current   boolean not null default true,
  yield_qty    numeric(10,3) not null default 1 check (yield_qty > 0),
  notes        text,
  created_by   uuid,
  created_at   timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, product_id) references public.products(tenant_id, id) on delete cascade,
  foreign key (tenant_id, variant_id) references public.product_variants(tenant_id, id) on delete cascade
);
create unique index recipes_one_current on public.recipes (product_id, coalesce(variant_id, '00000000-0000-0000-0000-000000000000'::uuid)) where is_current;
create unique index recipes_version on public.recipes (product_id, coalesce(variant_id, '00000000-0000-0000-0000-000000000000'::uuid), version);

create table public.recipe_ingredients (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null,
  recipe_id      uuid not null,
  ingredient_id  uuid not null,
  quantity       numeric(18,4) not null check (quantity > 0),
  unit_id        uuid not null references public.units(id),
  wastage_bps    integer not null default 0 check (wastage_bps between 0 and 10000),
  unique (recipe_id, ingredient_id),
  foreign key (tenant_id, recipe_id) references public.recipes(tenant_id, id) on delete cascade,
  foreign key (tenant_id, ingredient_id) references public.ingredients(tenant_id, id)
);

-- Converts a recipe quantity to the ingredient's stock unit. Fails loudly on
-- dimension mismatch (e.g. ml recipe against a kg ingredient).
create or replace function app.convert_qty(p_qty numeric, p_from uuid, p_to uuid) returns numeric
language plpgsql stable as $$
declare f record; t record;
begin
  if p_from = p_to then return p_qty; end if;
  select dimension, factor_to_base into f from public.units where id = p_from;
  select dimension, factor_to_base into t from public.units where id = p_to;
  if f.dimension is distinct from t.dimension then
    raise exception 'cannot convert between % and % units', f.dimension, t.dimension using errcode = 'check_violation';
  end if;
  return p_qty * f.factor_to_base / t.factor_to_base;
end $$;

-- Recipe food cost per product (current recipe, latest ingredient cost).
create or replace view public.recipe_costs with (security_invoker = true) as
select r.tenant_id, r.product_id, r.variant_id, r.id as recipe_id,
       round(sum(app.convert_qty(ri.quantity, ri.unit_id, i.unit_id)
                 * (1 + ri.wastage_bps / 10000.0)
                 * coalesce(i.last_cost_minor, 0)) / r.yield_qty) as cost_minor,
       bool_or(i.last_cost_minor is null) as has_missing_costs
from public.recipes r
join public.recipe_ingredients ri on ri.recipe_id = r.id
join public.ingredients i on i.id = ri.ingredient_id
where r.is_current
group by r.tenant_id, r.product_id, r.variant_id, r.id, r.yield_qty;

-- Deduct ingredients for an order. Idempotent: a second call is a no-op
-- (inventory_deducted_at + unique index on stock_movements).
create or replace function app.deduct_inventory_for_order(p_order_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_order public.orders;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if v_order.inventory_deducted_at is not null then return; end if;

  insert into public.stock_movements (tenant_id, branch_id, ingredient_id, movement_type, quantity,
                                      unit_cost_minor, reference_type, reference_id, reason, created_by)
  select v_order.tenant_id, v_order.branch_id, ri.ingredient_id, 'sale_deduction',
         -sum(app.convert_qty(ri.quantity, ri.unit_id, i.unit_id) * (1 + ri.wastage_bps / 10000.0) * oi.quantity / r.yield_qty),
         max(i.last_cost_minor), 'order', v_order.id, 'order #' || v_order.order_number, app.actor_id()
    from public.order_items oi
    join lateral (
      -- variant-specific recipe wins over the product-level recipe
      select * from public.recipes rr
       where rr.product_id = oi.product_id and rr.is_current
         and (rr.variant_id = oi.variant_id or rr.variant_id is null)
       order by (rr.variant_id is null)
       limit 1
    ) r on true
    join public.recipe_ingredients ri on ri.recipe_id = r.id
    join public.ingredients i on i.id = ri.ingredient_id
   where oi.order_id = v_order.id and oi.kitchen_status <> 'cancelled'
   group by ri.ingredient_id
  on conflict do nothing;

  update public.orders set inventory_deducted_at = now() where id = v_order.id;
end $$;

-- Reverse a previous deduction (cancellation/refund before food was made).
create or replace function app.reverse_inventory_for_order(p_order_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_order public.orders;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if v_order.inventory_deducted_at is null or v_order.inventory_reversed_at is not null then return; end if;

  insert into public.stock_movements (tenant_id, branch_id, ingredient_id, movement_type, quantity,
                                      unit_cost_minor, reference_type, reference_id, reason, created_by)
  select tenant_id, branch_id, ingredient_id, 'sale_reversal', -quantity, unit_cost_minor,
         'order', reference_id, 'reversal of order #' || v_order.order_number, app.actor_id()
    from public.stock_movements
   where reference_type = 'order' and reference_id = v_order.id and movement_type = 'sale_deduction'
  on conflict do nothing;

  update public.orders set inventory_reversed_at = now() where id = v_order.id;
end $$;

-- Hooks inventory into the order lifecycle according to the tenant's policy.
create or replace function app.orders_inventory_hook() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_stage public.inventory_deduction_stage;
begin
  if new.status is not distinct from old.status then return null; end if;
  select inventory_deduction_stage into v_stage from public.business_profile where tenant_id = new.tenant_id;
  v_stage := coalesce(v_stage, 'disabled');

  if v_stage = 'on_confirmed' and new.status = 'confirmed'
     or v_stage = 'on_completed' and new.status = 'completed' then
    perform app.deduct_inventory_for_order(new.id);
  elsif new.status = 'cancelled' and new.preparing_at is null then
    -- food was never started: put the stock back
    perform app.reverse_inventory_for_order(new.id);
  end if;
  return null;
end $$;
create trigger orders_inventory_hook after update of status on public.orders
  for each row execute function app.orders_inventory_hook();

-- -----------------------------------------------------------------------------
-- Suppliers & purchasing:  PO -> approve -> goods receipt -> stock -> invoice -> payment
-- -----------------------------------------------------------------------------
create table public.suppliers (
  id                   uuid primary key default gen_random_uuid(),
  tenant_id            uuid not null references public.tenants(id) on delete cascade,
  name                 text not null,
  contact_name         text,
  phone                text,
  email                citext,
  tax_registration_no  text,
  address              text,
  payment_terms_days   integer not null default 0 check (payment_terms_days between 0 and 365),
  notes                text,
  is_active            boolean not null default true,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  deleted_at           timestamptz,
  unique (tenant_id, id)
);
create unique index suppliers_name_live on public.suppliers (tenant_id, lower(name)) where deleted_at is null;
create trigger suppliers_touch before update on public.suppliers
  for each row execute function app.touch_updated_at();

alter table public.ingredients
  add constraint ingredients_default_supplier_fk foreign key (tenant_id, default_supplier_id)
  references public.suppliers(tenant_id, id);

create type public.po_status as enum ('draft', 'pending_approval', 'approved', 'partially_received', 'received', 'cancelled', 'closed');

create table public.purchase_orders (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null,
  branch_id       uuid not null,
  supplier_id     uuid not null,
  po_number       text not null,
  status          public.po_status not null default 'draft',
  order_date      date not null default current_date,
  expected_date   date,
  subtotal_minor  bigint not null default 0 check (subtotal_minor >= 0),
  tax_minor       bigint not null default 0 check (tax_minor >= 0),
  total_minor     bigint not null default 0 check (total_minor >= 0),
  notes           text,
  created_by      uuid,
  approved_by     uuid,
  approved_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check (status not in ('approved', 'partially_received', 'received', 'closed') or approved_at is not null),
  unique (tenant_id, po_number),
  unique (tenant_id, id),
  foreign key (tenant_id, branch_id) references public.branches(tenant_id, id),
  foreign key (tenant_id, supplier_id) references public.suppliers(tenant_id, id)
);
create trigger purchase_orders_touch before update on public.purchase_orders
  for each row execute function app.touch_updated_at();

create table public.purchase_order_items (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null,
  purchase_order_id  uuid not null,
  ingredient_id      uuid not null,
  quantity           numeric(18,4) not null check (quantity > 0),
  unit_id            uuid not null references public.units(id),
  unit_cost_minor    bigint not null check (unit_cost_minor >= 0),
  tax_rate_bps       integer not null default 0 check (tax_rate_bps between 0 and 10000),
  received_quantity  numeric(18,4) not null default 0 check (received_quantity >= 0),
  unique (tenant_id, id),
  foreign key (tenant_id, purchase_order_id) references public.purchase_orders(tenant_id, id) on delete cascade,
  foreign key (tenant_id, ingredient_id) references public.ingredients(tenant_id, id)
);

create table public.goods_receipts (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null,
  branch_id          uuid not null,
  purchase_order_id  uuid,
  supplier_id        uuid not null,
  receipt_number     text not null,
  status             text not null default 'draft' check (status in ('draft', 'posted', 'voided')),
  received_at        timestamptz not null default now(),
  received_by        uuid,
  notes              text,
  unique (tenant_id, receipt_number),
  unique (tenant_id, id),
  foreign key (tenant_id, branch_id) references public.branches(tenant_id, id),
  foreign key (tenant_id, purchase_order_id) references public.purchase_orders(tenant_id, id),
  foreign key (tenant_id, supplier_id) references public.suppliers(tenant_id, id)
);

create table public.goods_receipt_items (
  id                     uuid primary key default gen_random_uuid(),
  tenant_id              uuid not null,
  goods_receipt_id       uuid not null,
  purchase_order_item_id uuid,
  ingredient_id          uuid not null,
  quantity               numeric(18,4) not null check (quantity > 0),
  unit_id                uuid not null references public.units(id),
  unit_cost_minor        bigint not null check (unit_cost_minor >= 0),
  batch_code             text,
  expires_on             date,
  unique (tenant_id, id),
  foreign key (tenant_id, goods_receipt_id) references public.goods_receipts(tenant_id, id) on delete cascade,
  foreign key (tenant_id, purchase_order_item_id) references public.purchase_order_items(tenant_id, id),
  foreign key (tenant_id, ingredient_id) references public.ingredients(tenant_id, id)
);

-- Ingredient cost history derived from posted receipts.
create or replace view public.ingredient_cost_history with (security_invoker = true) as
select gri.tenant_id, gri.ingredient_id, gr.supplier_id, gr.received_at,
       gri.quantity, gri.unit_id, gri.unit_cost_minor, gr.id as goods_receipt_id
from public.goods_receipt_items gri
join public.goods_receipts gr on gr.id = gri.goods_receipt_id
where gr.status = 'posted';

create table public.purchase_invoices (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null,
  supplier_id        uuid not null,
  purchase_order_id  uuid,
  goods_receipt_id   uuid,
  invoice_number     text not null,
  invoice_date       date not null,
  due_date           date,
  subtotal_minor     bigint not null check (subtotal_minor >= 0),
  tax_minor          bigint not null default 0 check (tax_minor >= 0),
  total_minor        bigint not null check (total_minor >= 0),
  paid_minor         bigint not null default 0 check (paid_minor >= 0),
  status             text not null default 'unpaid' check (status in ('unpaid', 'partially_paid', 'paid', 'void')),
  attachment_path    text,
  created_at         timestamptz not null default now(),
  check (paid_minor <= total_minor),
  unique (tenant_id, supplier_id, invoice_number),
  unique (tenant_id, id),
  foreign key (tenant_id, supplier_id) references public.suppliers(tenant_id, id),
  foreign key (tenant_id, purchase_order_id) references public.purchase_orders(tenant_id, id),
  foreign key (tenant_id, goods_receipt_id) references public.goods_receipts(tenant_id, id)
);

create table public.purchase_payments (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null,
  invoice_id      uuid not null,
  amount_minor    bigint not null check (amount_minor > 0),
  paid_on         date not null default current_date,
  method          text not null check (method in ('cash', 'bank_transfer', 'upi', 'cheque', 'card', 'other')),
  reference       text,
  recorded_by     uuid,
  created_at      timestamptz not null default now(),
  foreign key (tenant_id, invoice_id) references public.purchase_invoices(tenant_id, id)
);

create or replace function app.apply_purchase_payment() returns trigger
language plpgsql as $$
begin
  update public.purchase_invoices
     set paid_minor = paid_minor + new.amount_minor,
         status = case when paid_minor + new.amount_minor >= total_minor then 'paid' else 'partially_paid' end
   where id = new.invoice_id;   -- CHECK (paid_minor <= total_minor) rejects overpayment
  return new;
end $$;
create trigger purchase_payments_apply after insert on public.purchase_payments
  for each row execute function app.apply_purchase_payment();
create trigger purchase_payments_append_only before update or delete on public.purchase_payments
  for each row execute function app.prevent_mutation();

create or replace view public.supplier_balances with (security_invoker = true) as
select s.tenant_id, s.id as supplier_id, s.name,
       coalesce(sum(pi.total_minor - pi.paid_minor) filter (where pi.status <> 'void'), 0) as outstanding_minor,
       min(pi.due_date) filter (where pi.status in ('unpaid', 'partially_paid')) as oldest_due_date
from public.suppliers s
left join public.purchase_invoices pi on pi.supplier_id = s.id
group by s.tenant_id, s.id, s.name;
