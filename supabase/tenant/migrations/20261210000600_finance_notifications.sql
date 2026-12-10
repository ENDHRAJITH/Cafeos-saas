-- =============================================================================
-- 0006 Expenses, notifications (WhatsApp), outbox for background jobs
-- =============================================================================

create table public.expense_categories (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  code        text not null check (code ~ '^[a-z_]{2,40}$'),
  name        text not null,
  -- used by the operating-profit estimate to separate COGS from operating costs
  cost_class  text not null default 'operating' check (cost_class in ('cogs', 'operating', 'payroll', 'non_operating')),
  is_system   boolean not null default false,
  is_active   boolean not null default true,
  unique (tenant_id, code),
  unique (tenant_id, id)
);

create table public.expenses (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null,
  branch_id       uuid,
  category_id     uuid not null,
  amount_minor    bigint not null check (amount_minor > 0),     -- excl. tax
  tax_minor       bigint not null default 0 check (tax_minor >= 0),
  expense_date    date not null,
  payee           text,
  description     text check (length(description) <= 1000),
  reference       text,
  payment_status  text not null default 'paid' check (payment_status in ('unpaid', 'partially_paid', 'paid')),
  payment_method  text check (payment_method in ('cash', 'bank_transfer', 'upi', 'card', 'cheque', 'other')),
  paid_on         date,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  unique (tenant_id, id),
  foreign key (tenant_id, category_id) references public.expense_categories(tenant_id, id),
  foreign key (tenant_id, branch_id) references public.branches(tenant_id, id)
);
create index expenses_tenant_date on public.expenses (tenant_id, expense_date) where deleted_at is null;
create trigger expenses_touch before update on public.expenses
  for each row execute function app.touch_updated_at();

create table public.expense_attachments (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null,
  expense_id    uuid not null,
  storage_path  text not null,            -- {tenant_id}/expenses/{expense_id}/{uuid}.{ext}
  mime_type     text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  size_bytes    integer not null check (size_bytes between 1 and 10485760),
  uploaded_by   uuid,
  created_at    timestamptz not null default now(),
  check (storage_path like tenant_id::text || '/%'),
  foreign key (tenant_id, expense_id) references public.expenses(tenant_id, id) on delete cascade
);

-- -----------------------------------------------------------------------------
-- Notifications
-- -----------------------------------------------------------------------------
create table public.whatsapp_templates (
  id                    uuid primary key default gen_random_uuid(),
  tenant_id             uuid not null references public.tenants(id) on delete cascade,
  event_key             text not null check (event_key in (
                          'order_confirmed', 'payment_confirmed', 'order_accepted', 'order_preparing',
                          'order_ready', 'order_completed', 'order_cancelled', 'refund_update',
                          'feedback_request', 'digital_invoice', 'marketing')),
  name                  text not null check (name ~ '^[a-z0-9_]{1,512}$'),   -- Meta template name
  language              text not null default 'en',
  category              text not null check (category in ('utility', 'marketing', 'authentication')),
  body_preview          text not null,
  variables             jsonb not null default '[]'::jsonb,  -- ordered list of variable sources e.g. ["order.number"]
  approval_status       text not null default 'draft' check (approval_status in ('draft', 'pending', 'approved', 'rejected', 'paused', 'disabled')),
  provider_template_id  text,
  rejection_reason      text,
  last_synced_at        timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (tenant_id, name, language),
  unique (tenant_id, id)
);
create trigger whatsapp_templates_touch before update on public.whatsapp_templates
  for each row execute function app.touch_updated_at();

create table public.notification_preferences (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  branch_id   uuid,                                      -- null = tenant default
  order_type  public.order_type,                         -- null = all order types
  event_key   text not null,
  channel     text not null check (channel in ('whatsapp', 'email', 'pickup_screen', 'staff_alert')),
  is_enabled  boolean not null default true,
  updated_at  timestamptz not null default now(),
  -- NULLS NOT DISTINCT (PG15+): one row per scope even when branch/order_type are null
  constraint notification_preferences_unique unique nulls not distinct (tenant_id, branch_id, order_type, event_key, channel)
);

create table public.notification_logs (
  id                   uuid primary key default gen_random_uuid(),
  tenant_id            uuid not null,
  order_id             uuid,
  customer_id          uuid,
  channel              text not null check (channel in ('whatsapp', 'email', 'pickup_screen', 'staff_alert')),
  event_key            text not null,
  template_id          uuid,
  recipient            text,                  -- phone/email (masked in UI)
  status               text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'skipped')),
  skip_reason          text,                  -- e.g. 'no_consent', 'integration_not_configured'
  provider_message_id  text,
  attempts             integer not null default 0,
  next_attempt_at      timestamptz default now(),
  last_error           text,
  payload              jsonb not null default '{}'::jsonb,
  dedupe_key           text not null,         -- 'order:<id>:order_ready:whatsapp'
  created_at           timestamptz not null default now(),
  sent_at              timestamptz,
  delivered_at         timestamptz,
  unique (tenant_id, dedupe_key),
  foreign key (tenant_id, order_id) references public.orders(tenant_id, id) on delete set null (order_id),
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id) on delete set null (customer_id),
  foreign key (tenant_id, template_id) references public.whatsapp_templates(tenant_id, id)
);
create unique index notification_logs_provider_msg on public.notification_logs (provider_message_id) where provider_message_id is not null;
create index notification_logs_due on public.notification_logs (next_attempt_at) where status in ('queued', 'failed') and attempts < 5;

create table public.notification_webhooks (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid references public.tenants(id) on delete cascade,
  provider         text not null,
  event_id         text not null,
  payload          jsonb not null,
  signature_valid  boolean not null,
  received_at      timestamptz not null default now(),
  processed_at     timestamptz,
  unique (provider, event_id)
);

-- Transactional outbox: business events written in the same transaction as the
-- state change; a worker delivers them (WhatsApp, n8n, email, analytics).
-- A notification failure therefore can never roll back an order.
create table public.outbox_events (
  id            bigint generated always as identity primary key,
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  topic         text not null,                -- 'order.status_changed'
  aggregate_id  uuid,
  payload       jsonb not null,
  status        text not null default 'pending' check (status in ('pending', 'processing', 'done', 'failed', 'dead')),
  attempts      integer not null default 0,
  available_at  timestamptz not null default now(),
  locked_until  timestamptz,
  last_error    text,
  created_at    timestamptz not null default now(),
  processed_at  timestamptz
);
create index outbox_events_due on public.outbox_events (available_at) where status in ('pending', 'failed');

create or replace function app.orders_outbox() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    insert into public.outbox_events (tenant_id, topic, aggregate_id, payload)
    values (new.tenant_id, 'order.status_changed', new.id,
            jsonb_build_object('order_id', new.id, 'branch_id', new.branch_id,
                               'from', case when tg_op = 'UPDATE' then old.status end,
                               'to', new.status, 'order_type', new.order_type,
                               'order_number', new.order_number));
  end if;
  return null;
end $$;
create trigger orders_outbox after insert or update of status on public.orders
  for each row execute function app.orders_outbox();

-- Worker claim: SKIP LOCKED lets several workers run safely in parallel.
create or replace function public.claim_outbox_events(p_limit integer default 20, p_lease_seconds integer default 60)
returns setof public.outbox_events
language sql security definer set search_path = public, pg_temp as $$
  update public.outbox_events e
     set status = 'processing', attempts = attempts + 1,
         locked_until = now() + make_interval(secs => p_lease_seconds)
   where e.id in (
     select id from public.outbox_events
      where (status in ('pending', 'failed') and available_at <= now())
         or (status = 'processing' and locked_until < now())
      order by id
      limit p_limit
      for update skip locked)
  returning e.*;
$$;
