-- =============================================================================
-- Phase 6: WhatsApp order updates (free, self-hosted)
--
-- Two modes, chosen by the business:
--   click_to_chat  staff tap a wa.me link that opens WhatsApp with the message
--                  filled in; nothing is sent automatically (no gateway needed)
--   gateway        messages are sent automatically through a self-hosted
--                  Evolution API server (open source, Apache-2.0) linked to the
--                  business's WhatsApp by QR code. This is NOT Meta's official
--                  API: WhatsApp may restrict or ban numbers used this way.
--
-- Messages go out only for customers who ticked the WhatsApp updates consent.
-- Delivery is asynchronous (outbox → notification_logs → worker), so a failed
-- message can never block or roll back an order.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Settings (no secrets here; the gateway API key is in private.integration_secrets)
-- -----------------------------------------------------------------------------
create table public.whatsapp_settings (
  tenant_id         uuid primary key references public.tenants(id) on delete cascade,
  mode              text not null default 'off' check (mode in ('off', 'click_to_chat', 'gateway')),
  gateway_url       text check (gateway_url is null or gateway_url ~ '^https?://[^\s/$.?#].[^\s]*$'),
  instance_name     text check (instance_name is null or instance_name ~ '^[A-Za-z0-9_-]{3,64}$'),
  events            jsonb not null default '{"order_confirmed": true, "order_ready": true, "order_cancelled": true}'::jsonb,
  messages          jsonb not null default '{}'::jsonb,   -- event_key -> custom text; empty = built-in wording
  connection_state  text not null default 'unknown' check (connection_state in ('unknown', 'open', 'connecting', 'close', 'error')),
  last_checked_at   timestamptz,
  last_error        text check (length(last_error) <= 500),
  updated_at        timestamptz not null default now(),
  check (mode <> 'gateway' or (gateway_url is not null and instance_name is not null)),
  check (jsonb_typeof(events) = 'object' and jsonb_typeof(messages) = 'object')
);
create trigger whatsapp_settings_touch before update on public.whatsapp_settings
  for each row execute function app.touch_updated_at();
-- Audit configuration changes only (connection checks are routine, not audited).
create trigger whatsapp_settings_audit_ins after insert or delete on public.whatsapp_settings
  for each row execute function app.audit_row_change();
create trigger whatsapp_settings_audit_upd after update of mode, gateway_url, instance_name, events, messages on public.whatsapp_settings
  for each row execute function app.audit_row_change();

alter table public.whatsapp_settings enable row level security;
alter table public.whatsapp_settings force row level security;
create policy whatsapp_settings_read on public.whatsapp_settings for select to authenticated
  using (app.is_tenant_member(tenant_id));
create policy whatsapp_settings_insert on public.whatsapp_settings for insert to authenticated
  with check (app.can_write(tenant_id, 'integrations.manage'));
create policy whatsapp_settings_update on public.whatsapp_settings for update to authenticated
  using (app.can_write(tenant_id, 'integrations.manage'))
  with check (app.can_write(tenant_id, 'integrations.manage'));
revoke all on public.whatsapp_settings from anon, authenticated;
grant select, insert on public.whatsapp_settings to authenticated;
-- Connection status columns are written only by the server (service role).
grant update (tenant_id, mode, gateway_url, instance_name, events, messages) on public.whatsapp_settings to authenticated;  -- tenant_id: upsert SETs it (RLS keeps it in the tenant)

-- -----------------------------------------------------------------------------
-- Encrypted integration secrets, tenant side. Ciphertext only (AES-256-GCM by
-- the app); not reachable by anon/authenticated and not exposed over the API.
-- -----------------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table private.integration_secrets (
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  name         text not null check (name ~ '^[a-z0-9_.]{3,64}$'),
  ciphertext   text not null,
  key_version  integer not null default 1,
  hint         text check (length(hint) <= 8),     -- last characters, for "saved ••••1234"
  updated_at   timestamptz not null default now(),
  primary key (tenant_id, name)
);
revoke all on all tables in schema private from public, anon, authenticated;

create or replace function public.put_integration_secret(p_tenant uuid, p_name text, p_ciphertext text, p_key_version integer, p_hint text)
returns void language plpgsql security definer set search_path = private, public, pg_temp as $$
begin
  insert into private.integration_secrets (tenant_id, name, ciphertext, key_version, hint)
  values (p_tenant, p_name, p_ciphertext, p_key_version, p_hint)
  on conflict (tenant_id, name) do update
    set ciphertext = excluded.ciphertext, key_version = excluded.key_version, hint = excluded.hint, updated_at = now();
  perform app.write_audit(p_tenant, 'integration.secret_saved', 'integration_secret', p_name, null,
                          jsonb_build_object('name', p_name), null);
end $$;

create or replace function public.get_integration_secret(p_tenant uuid, p_name text)
returns table (ciphertext text, key_version integer)
language sql stable security definer set search_path = private, public, pg_temp as $$
  select s.ciphertext, s.key_version from private.integration_secrets s where s.tenant_id = p_tenant and s.name = p_name
$$;

create or replace function public.integration_secret_hint(p_tenant uuid, p_name text)
returns text language sql stable security definer set search_path = private, public, pg_temp as $$
  select coalesce(s.hint, '') from private.integration_secrets s where s.tenant_id = p_tenant and s.name = p_name
$$;

create or replace function public.delete_integration_secret(p_tenant uuid, p_name text)
returns void language plpgsql security definer set search_path = private, public, pg_temp as $$
begin
  delete from private.integration_secrets where tenant_id = p_tenant and name = p_name;
  perform app.write_audit(p_tenant, 'integration.secret_deleted', 'integration_secret', p_name, null, null, null);
end $$;

revoke all on function public.put_integration_secret(uuid, text, text, integer, text) from public, anon, authenticated;
revoke all on function public.get_integration_secret(uuid, text) from public, anon, authenticated;
revoke all on function public.integration_secret_hint(uuid, text) from public, anon, authenticated;
revoke all on function public.delete_integration_secret(uuid, text) from public, anon, authenticated;
grant execute on function public.put_integration_secret(uuid, text, text, integer, text) to service_role;
grant execute on function public.get_integration_secret(uuid, text) to service_role;
grant execute on function public.integration_secret_hint(uuid, text) to service_role;
grant execute on function public.delete_integration_secret(uuid, text) to service_role;

-- -----------------------------------------------------------------------------
-- Outbox completion (the worker marks each claimed event done or retries it).
-- -----------------------------------------------------------------------------
create or replace function public.complete_outbox_event(p_id bigint, p_ok boolean, p_error text default null)
returns void language sql security definer set search_path = public, pg_temp as $$
  update public.outbox_events
     set status = case when p_ok then 'done' when attempts >= 8 then 'dead' else 'failed' end,
         processed_at = case when p_ok then now() else processed_at end,
         last_error = left(p_error, 500),
         locked_until = null,
         available_at = case when p_ok then available_at else now() + make_interval(secs => least(3600, 30 * power(2, attempts)::int)) end
   where id = p_id
$$;
revoke all on function public.complete_outbox_event(bigint, boolean, text) from public, anon, authenticated;
grant execute on function public.complete_outbox_event(bigint, boolean, text) to service_role;

-- -----------------------------------------------------------------------------
-- Decide whether an order event becomes a WhatsApp message. Always writes one
-- notification_logs row per (order, event) so staff can see why a message was
-- or wasn't sent. Returns the log status. p_event_at is when the order changed:
-- old events (a backlog from before WhatsApp was switched on, or a worker that
-- was down for hours) are dropped, never sent late.
-- -----------------------------------------------------------------------------
create or replace function public.queue_order_notification(p_tenant uuid, p_order_id uuid, p_event_key text,
                                                           p_event_at timestamptz default now())
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_order    public.orders;
  v_settings public.whatsapp_settings;
  v_consent  boolean;
  v_status   text := 'queued';
  v_skip     text;
begin
  if p_event_key not in ('order_confirmed', 'order_ready', 'order_cancelled') then
    return 'ignored';
  end if;
  if p_event_at < now() - interval '2 hours' then
    return 'ignored';
  end if;
  select * into v_order from public.orders where tenant_id = p_tenant and id = p_order_id;
  if not found then return 'ignored'; end if;
  select * into v_settings from public.whatsapp_settings where tenant_id = p_tenant;

  if v_settings is null or v_settings.mode <> 'gateway' then
    return 'ignored';                         -- no automatic messages: nothing to log
  elsif not coalesce((v_settings.events->>p_event_key)::boolean, false) then
    v_status := 'skipped'; v_skip := 'event_disabled';
  elsif v_order.customer_phone is null or v_order.customer_id is null then
    v_status := 'skipped'; v_skip := 'no_phone';
  else
    select c.granted into v_consent from public.customer_consents c
     where c.tenant_id = p_tenant and c.customer_id = v_order.customer_id
       and c.channel = 'whatsapp' and c.purpose = 'transactional'
     order by c.captured_at desc limit 1;
    if not coalesce(v_consent, false) then
      v_status := 'skipped'; v_skip := 'no_consent';
    end if;
  end if;

  insert into public.notification_logs (tenant_id, order_id, customer_id, channel, event_key, recipient, status, skip_reason,
                                        payload, dedupe_key, next_attempt_at)
  values (p_tenant, p_order_id, v_order.customer_id, 'whatsapp', p_event_key, v_order.customer_phone, v_status, v_skip,
          jsonb_build_object('order_number', v_order.order_number, 'order_type', v_order.order_type, 'source', v_order.source),
          'order:' || p_order_id || ':' || p_event_key || ':whatsapp',
          case when v_status = 'queued' then now() end)
  on conflict (tenant_id, dedupe_key) do nothing;
  return v_status;
end $$;
revoke all on function public.queue_order_notification(uuid, uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.queue_order_notification(uuid, uuid, text, timestamptz) to service_role;

-- Worker claim: due queued / retryable messages. SKIP LOCKED for parallel workers.
create or replace function public.claim_due_notifications(p_limit integer default 20)
returns setof public.notification_logs
language sql security definer set search_path = public, pg_temp as $$
  update public.notification_logs n
     set status = 'sending', attempts = attempts + 1,
         next_attempt_at = now() + interval '5 minutes'      -- lease: a crashed worker's rows come back
   where n.id in (
     select id from public.notification_logs
      where channel = 'whatsapp' and attempts < 5 and next_attempt_at <= now()
        and (status in ('queued', 'failed') or status = 'sending')
      order by next_attempt_at
      limit p_limit
      for update skip locked)
  returning n.*;
$$;
revoke all on function public.claim_due_notifications(integer) from public, anon, authenticated;
grant execute on function public.claim_due_notifications(integer) to service_role;

create or replace function public.finish_notification(p_id uuid, p_ok boolean, p_provider_message_id text default null,
                                                     p_error text default null, p_retry boolean default true)
returns void language sql security definer set search_path = public, pg_temp as $$
  update public.notification_logs
     set status = case when p_ok then 'sent' else 'failed' end,
         provider_message_id = coalesce(p_provider_message_id, provider_message_id),
         sent_at = case when p_ok then now() else sent_at end,
         last_error = case when p_ok then null else left(p_error, 500) end,
         -- not retryable (e.g. number not on WhatsApp) or out of attempts: stop
         attempts = case when not p_ok and not p_retry then 5 else attempts end,
         next_attempt_at = case when p_ok then null else now() + make_interval(secs => 60 * power(2, attempts)::int) end
   where id = p_id
$$;
revoke all on function public.finish_notification(uuid, boolean, text, text, boolean) from public, anon, authenticated;
grant execute on function public.finish_notification(uuid, boolean, text, text, boolean) to service_role;

-- Connection status from the gateway (server only).
create or replace function public.set_whatsapp_connection(p_tenant uuid, p_state text, p_error text default null)
returns void language sql security definer set search_path = public, pg_temp as $$
  update public.whatsapp_settings
     set connection_state = p_state, last_checked_at = now(), last_error = left(p_error, 500)
   where tenant_id = p_tenant
$$;
revoke all on function public.set_whatsapp_connection(uuid, text, text) from public, anon, authenticated;
grant execute on function public.set_whatsapp_connection(uuid, text, text) to service_role;

-- -----------------------------------------------------------------------------
-- POS: the cashier can record that the customer agreed to WhatsApp updates.
-- Same function as Phase 5 plus p_order.whatsapp_consent.
-- -----------------------------------------------------------------------------
create or replace function app.record_pos_consent(p_tenant uuid, p_customer uuid, p_actor uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.customer_consents (tenant_id, customer_id, channel, purpose, granted, source, evidence)
  values (p_tenant, p_customer, 'whatsapp', 'transactional', true, 'pos',
          jsonb_build_object('recorded_by', p_actor, 'wording', 'Customer agreed at the counter to WhatsApp updates about this order.'));
end $$;
revoke all on function app.record_pos_consent(uuid, uuid, uuid) from public, anon, authenticated;

create or replace function app.pos_consent_after_insert() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.source = 'pos' and new.customer_id is not null
     and coalesce(current_setting('app.pos_whatsapp_consent', true), '') = 'on' then
    perform app.record_pos_consent(new.tenant_id, new.customer_id, app.actor_id());
  end if;
  return null;
end $$;
create trigger orders_pos_consent after insert on public.orders
  for each row execute function app.pos_consent_after_insert();

-- Wrapper used by the app: sets the consent flag for this transaction, then
-- creates the POS order. Service role only, like create_pos_order.
create or replace function public.create_pos_order_v2(
  p_tenant uuid, p_actor uuid, p_branch uuid, p_idempotency_key text, p_order jsonb, p_items jsonb,
  p_payments jsonb default '[]'::jsonb
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform set_config('app.pos_whatsapp_consent',
                     case when coalesce((p_order->>'whatsapp_consent')::boolean, false)
                               and nullif(btrim(p_order->>'customer_phone'), '') is not null then 'on' else 'off' end, true);
  return public.create_pos_order(p_tenant, p_actor, p_branch, p_idempotency_key, p_order, p_items, p_payments);
end $$;
revoke all on function public.create_pos_order_v2(uuid, uuid, uuid, text, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.create_pos_order_v2(uuid, uuid, uuid, text, jsonb, jsonb, jsonb) to service_role;
