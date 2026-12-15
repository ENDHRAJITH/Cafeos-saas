-- =============================================================================
-- WhatsApp: choose the self-hosted gateway, OpenWA or Evolution API.
--
-- Existing set-ups keep Evolution; new ones start with OpenWA
-- (https://github.com/rmyndharis/OpenWA). For OpenWA, instance_name is the
-- OpenWA session name. The API key stays encrypted in
-- private.integration_secrets ('whatsapp.gateway_api_key').
-- =============================================================================
alter table public.whatsapp_settings
  add column gateway_provider text not null default 'evolution' check (gateway_provider in ('evolution', 'openwa'));
alter table public.whatsapp_settings alter column gateway_provider set default 'openwa';

grant update (gateway_provider) on public.whatsapp_settings to authenticated;

-- Audit a gateway change like the other configuration columns.
drop trigger whatsapp_settings_audit_upd on public.whatsapp_settings;
create trigger whatsapp_settings_audit_upd after update of mode, gateway_provider, gateway_url, instance_name, events, messages
  on public.whatsapp_settings
  for each row execute function app.audit_row_change();
