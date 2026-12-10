-- =============================================================================
-- 0002 Menu, kitchen stations, tables, QR codes, reservations
-- =============================================================================

create type public.food_type as enum ('veg', 'non_veg', 'egg', 'vegan');

create table public.kitchen_stations (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null,
  branch_id   uuid not null,
  name        text not null,                 -- "Grill", "Beverages"
  sort_order  integer not null default 0,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (branch_id, name),
  unique (tenant_id, id),
  foreign key (tenant_id, branch_id) references public.branches(tenant_id, id) on delete cascade
);
create trigger kitchen_stations_touch before update on public.kitchen_stations
  for each row execute function app.touch_updated_at();

create table public.categories (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  parent_id    uuid,
  name         text not null check (length(name) between 1 and 80),
  slug         text not null check (slug ~ '^[a-z0-9-]{1,80}$'),
  description  text,
  image_path   text,
  sort_order   integer not null default 0,
  is_active    boolean not null default true,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  deleted_at   timestamptz,
  unique (tenant_id, id),
  foreign key (tenant_id, parent_id) references public.categories(tenant_id, id)
);
create unique index categories_slug_live on public.categories (tenant_id, slug) where deleted_at is null;
create trigger categories_touch before update on public.categories
  for each row execute function app.touch_updated_at();

create table public.products (
  id                  uuid primary key default gen_random_uuid(),
  tenant_id           uuid not null references public.tenants(id) on delete cascade,
  category_id         uuid not null,
  name                text not null check (length(name) between 1 and 120),
  description         text check (length(description) <= 2000),
  sku                 text,
  image_path          text,
  base_price_minor    bigint not null check (base_price_minor >= 0),
  food_type           public.food_type not null default 'veg',
  allergens           text[] not null default '{}',
  tags                text[] not null default '{}',
  is_available        boolean not null default true,   -- quick "86" toggle
  is_featured         boolean not null default false,
  is_seasonal         boolean not null default false,
  prep_time_minutes   integer check (prep_time_minutes is null or prep_time_minutes between 0 and 600),
  tax_setting_id      uuid,
  kitchen_station_id  uuid,
  sort_order          integer not null default 0,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  deleted_at          timestamptz,
  unique (tenant_id, id),
  foreign key (tenant_id, category_id) references public.categories(tenant_id, id),
  foreign key (tenant_id, tax_setting_id) references public.tax_settings(tenant_id, id),
  foreign key (tenant_id, kitchen_station_id) references public.kitchen_stations(tenant_id, id)
);
create unique index products_sku_live on public.products (tenant_id, sku) where sku is not null and deleted_at is null;
create index products_category_idx on public.products (tenant_id, category_id) where deleted_at is null;
create trigger products_touch before update on public.products
  for each row execute function app.touch_updated_at();

-- Branch-specific menu: price override / availability per branch.
create table public.product_branch_overrides (
  tenant_id         uuid not null,
  product_id        uuid not null,
  branch_id         uuid not null,
  price_override_minor bigint check (price_override_minor is null or price_override_minor >= 0),
  is_listed         boolean not null default true,
  is_available      boolean not null default true,
  updated_at        timestamptz not null default now(),
  primary key (product_id, branch_id),
  foreign key (tenant_id, product_id) references public.products(tenant_id, id) on delete cascade,
  foreign key (tenant_id, branch_id) references public.branches(tenant_id, id) on delete cascade
);

create table public.product_variants (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null,
  product_id   uuid not null,
  name         text not null,                  -- "Regular", "Large"
  price_minor  bigint not null check (price_minor >= 0),   -- absolute price of this variant
  is_default   boolean not null default false,
  is_active    boolean not null default true,
  sort_order   integer not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (product_id, name),
  unique (tenant_id, id),
  foreign key (tenant_id, product_id) references public.products(tenant_id, id) on delete cascade
);
create unique index product_variants_one_default on public.product_variants (product_id) where is_default;
create trigger product_variants_touch before update on public.product_variants
  for each row execute function app.touch_updated_at();

-- Customisation groups ("Choose your sauce", min 0 max 2) and their options.
create table public.addon_groups (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  name        text not null,
  min_select  integer not null default 0 check (min_select >= 0),
  max_select  integer not null default 1 check (max_select >= 1),
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check (max_select >= min_select),
  unique (tenant_id, name),
  unique (tenant_id, id)
);
create trigger addon_groups_touch before update on public.addon_groups
  for each row execute function app.touch_updated_at();

create table public.addons (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null,
  group_id     uuid not null,
  name         text not null,                  -- "Extra Cheese"
  price_minor  bigint not null default 0 check (price_minor >= 0),
  food_type    public.food_type not null default 'veg',
  is_available boolean not null default true,
  sort_order   integer not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (group_id, name),
  unique (tenant_id, id),
  foreign key (tenant_id, group_id) references public.addon_groups(tenant_id, id) on delete cascade
);
create trigger addons_touch before update on public.addons
  for each row execute function app.touch_updated_at();

create table public.product_addons (
  tenant_id       uuid not null,
  product_id      uuid not null,
  addon_group_id  uuid not null,
  sort_order      integer not null default 0,
  primary key (product_id, addon_group_id),
  foreign key (tenant_id, product_id) references public.products(tenant_id, id) on delete cascade,
  foreign key (tenant_id, addon_group_id) references public.addon_groups(tenant_id, id) on delete cascade
);

-- Time/date windows in which a product (or a whole category) is orderable.
create table public.product_availability (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  product_id   uuid,
  category_id  uuid,
  branch_id    uuid,                         -- null = all branches
  weekdays     smallint[] not null default '{0,1,2,3,4,5,6}',
  start_time   time,
  end_time     time,
  start_date   date,
  end_date     date,
  created_at   timestamptz not null default now(),
  check ((product_id is null) <> (category_id is null)),
  check (start_date is null or end_date is null or end_date >= start_date),
  foreign key (tenant_id, product_id) references public.products(tenant_id, id) on delete cascade,
  foreign key (tenant_id, category_id) references public.categories(tenant_id, id) on delete cascade
);

-- -----------------------------------------------------------------------------
-- Tables, QR codes, sessions, reservations
-- -----------------------------------------------------------------------------
create type public.table_status as enum ('available', 'occupied', 'reserved', 'out_of_service');
create type public.qr_kind as enum ('table', 'takeaway', 'counter');

create table public.restaurant_tables (
  id                  uuid primary key default gen_random_uuid(),
  tenant_id           uuid not null,
  branch_id           uuid not null,
  label               text not null check (label ~ '^[A-Za-z0-9 -]{1,20}$'),   -- "T05"
  capacity            integer not null default 4 check (capacity between 1 and 100),
  area                text,                                                  -- "Patio"
  status              public.table_status not null default 'available',
  merged_into_table_id uuid,
  is_active           boolean not null default true,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (branch_id, label),
  unique (tenant_id, id),
  foreign key (tenant_id, branch_id) references public.branches(tenant_id, id) on delete cascade,
  foreign key (tenant_id, merged_into_table_id) references public.restaurant_tables(tenant_id, id)
);
create trigger restaurant_tables_touch before update on public.restaurant_tables
  for each row execute function app.touch_updated_at();

-- token: 128-bit random, URL-safe. URL: /order/{tenant-slug}/{token}
-- The token, not the human table label, identifies the table — labels are guessable.
create table public.qr_codes (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null,
  branch_id       uuid not null,
  table_id        uuid,
  kind            public.qr_kind not null,
  token           text not null unique check (token ~ '^[A-Za-z0-9_-]{22,64}$'),
  is_active       boolean not null default true,
  scan_count      bigint not null default 0,
  last_scanned_at timestamptz,
  replaced_by_id  uuid,
  created_at      timestamptz not null default now(),
  deactivated_at  timestamptz,
  check ((kind = 'table') = (table_id is not null)),
  unique (tenant_id, id),
  foreign key (tenant_id, branch_id) references public.branches(tenant_id, id) on delete cascade,
  foreign key (tenant_id, table_id) references public.restaurant_tables(tenant_id, id) on delete cascade
);
create unique index qr_codes_one_active_per_table on public.qr_codes (table_id) where is_active and table_id is not null;

create table public.table_sessions (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null,
  branch_id    uuid not null,
  table_id     uuid not null,
  guest_count  integer check (guest_count is null or guest_count between 1 and 200),
  status       text not null default 'open' check (status in ('open', 'closed', 'transferred', 'merged')),
  opened_by    uuid,
  opened_at    timestamptz not null default now(),
  closed_at    timestamptz,
  transferred_to_table_id uuid,
  merged_table_ids uuid[] not null default '{}',
  unique (tenant_id, id),
  foreign key (tenant_id, table_id) references public.restaurant_tables(tenant_id, id) on delete cascade,
  foreign key (tenant_id, branch_id) references public.branches(tenant_id, id) on delete cascade
);
create unique index table_sessions_one_open on public.table_sessions (table_id) where status = 'open';
