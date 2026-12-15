import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getIntegrationSecret } from "@/lib/integrations/secrets";
import type { WhatsAppEvent, WhatsAppMode } from "@/domain/notifications/whatsapp";
import type { GatewayConfig, GatewayProvider } from "./evolution";

export const GATEWAY_KEY_NAME = "whatsapp.gateway_api_key";

export {
  canStoreSecrets, deleteIntegrationSecret, getIntegrationSecret, integrationAad, putIntegrationSecret, secretHint,
} from "@/lib/integrations/secrets";

export type WhatsAppSettings = {
  mode: WhatsAppMode;
  gateway_provider: GatewayProvider;
  gateway_url: string | null;
  instance_name: string | null;
  events: Partial<Record<WhatsAppEvent, boolean>>;
  messages: Partial<Record<WhatsAppEvent, string>>;
  connection_state: "unknown" | "open" | "connecting" | "close" | "error";
  last_checked_at: string | null;
  last_error: string | null;
};

export const SETTINGS_COLUMNS = "mode, gateway_provider, gateway_url, instance_name, events, messages, connection_state, last_checked_at, last_error";

export const DEFAULT_SETTINGS: WhatsAppSettings = {
  mode: "off", gateway_provider: "openwa", gateway_url: null, instance_name: null,
  events: { order_confirmed: true, order_ready: true, order_cancelled: true }, messages: {},
  connection_state: "unknown", last_checked_at: null, last_error: null,
};

export async function loadWhatsAppSettings(db: SupabaseClient, tenantId: string): Promise<WhatsAppSettings> {
  const { data, error } = await db.from("whatsapp_settings").select(SETTINGS_COLUMNS).eq("tenant_id", tenantId).maybeSingle<WhatsAppSettings>();
  if (error) throw new Error(`whatsapp settings load failed: ${error.message}`);
  return data ?? DEFAULT_SETTINGS;
}

/** Gateway config with the decrypted key, or null when gateway mode isn't fully set up. */
export async function gatewayConfig(admin: SupabaseClient, tenantId: string, s: WhatsAppSettings): Promise<GatewayConfig | null> {
  if (!s.gateway_url || !s.instance_name) return null;
  const apiKey = await getIntegrationSecret(admin, tenantId, GATEWAY_KEY_NAME);
  return apiKey ? { url: s.gateway_url, apiKey, instance: s.instance_name, provider: s.gateway_provider } : null;
}
