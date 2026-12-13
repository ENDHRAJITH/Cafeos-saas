import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { keyring } from "@/lib/crypto/keyring";
import { decryptSecret, encryptSecret } from "@/lib/crypto/secrets";

/**
 * Tenant integration secrets live in the tenant's own data plane
 * (private.integration_secrets), encrypted with SECRETS_ENCRYPTION_KEY before
 * they leave the server. The database never sees the plaintext; the browser
 * only ever sees the last 4 characters.
 */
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
