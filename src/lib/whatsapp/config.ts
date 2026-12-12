import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { keyring } from "@/lib/crypto/keyring";
import { decryptSecret, encryptSecret } from "@/lib/crypto/secrets";
import type { WhatsAppEvent, WhatsAppMode } from "@/domain/notifications/whatsapp";
import type { GatewayConfig } from "./evolution";

/**
 * Tenant integration secrets live in the tenant's own data plane
 * (private.integration_secrets), encrypted with SECRETS_ENCRYPTION_KEY before
 * they leave the server. The database never sees the plaintext; the browser
 * only ever sees the last 4 characters.
 */
export const GATEWAY_KEY_NAME = "whatsapp.gateway_api_key";

/** False in a deployment without an encryption key (secrets can't be stored safely). */
export function canStoreSecrets(): boolean {
  return keyring() !== null;
}

export const integrationAad = (tenantId: string, name: string) => `tenant:${tenantId}:${name}`;
const aad = integrationAad;

/** `admin` must be a data-plane service client, used only after authorization. */
export async function putIntegrationSecret(admin: SupabaseClient, tenantId: string, name: string, value: string): Promise<void> {
  const k = keyring();
  if (!k) throw new Error("SECRETS_ENCRYPTION_KEY is not configured");
  const { error } = await admin.rpc("put_integration_secret", {
    p_tenant: tenantId, p_name: name, p_ciphertext: encryptSecret(value, k.current.key, aad(tenantId, name)),
    p_key_version: k.current.version, p_hint: value.slice(-4),
  });
  if (error) throw new Error(`secret save failed: ${error.message}`);
}

export async function getIntegrationSecret(admin: SupabaseClient, tenantId: string, name: string): Promise<string | null> {
  const k = keyring();
  if (!k) return null;
  const { data, error } = await admin.rpc("get_integration_secret", { p_tenant: tenantId, p_name: name });
  if (error) throw new Error(`secret read failed: ${error.message}`);
  const row = (data as { ciphertext: string; key_version: number }[] | null)?.[0];
  if (!row) return null;
  const key = k.keyFor(row.key_version);
  if (!key) throw new Error(`secret is encrypted with key version ${row.key_version}, which is not in SECRETS_PREVIOUS_KEYS`);
  return decryptSecret(row.ciphertext, key, aad(tenantId, name));
}

export async function secretHint(admin: SupabaseClient, tenantId: string, name: string): Promise<string | null> {
  const { data, error } = await admin.rpc("integration_secret_hint", { p_tenant: tenantId, p_name: name });
  if (error) throw new Error(`secret lookup failed: ${error.message}`);
  return typeof data === "string" ? data : null;
}

export async function deleteIntegrationSecret(admin: SupabaseClient, tenantId: string, name: string): Promise<void> {
  const { error } = await admin.rpc("delete_integration_secret", { p_tenant: tenantId, p_name: name });
  if (error) throw new Error(`secret delete failed: ${error.message}`);
}

export type WhatsAppSettings = {
  mode: WhatsAppMode;
  gateway_url: string | null;
  instance_name: string | null;
  events: Partial<Record<WhatsAppEvent, boolean>>;
  messages: Partial<Record<WhatsAppEvent, string>>;
  connection_state: "unknown" | "open" | "connecting" | "close" | "error";
  last_checked_at: string | null;
  last_error: string | null;
};

export const SETTINGS_COLUMNS = "mode, gateway_url, instance_name, events, messages, connection_state, last_checked_at, last_error";

export const DEFAULT_SETTINGS: WhatsAppSettings = {
  mode: "off", gateway_url: null, instance_name: null,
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
  return apiKey ? { url: s.gateway_url, apiKey, instance: s.instance_name } : null;
}
