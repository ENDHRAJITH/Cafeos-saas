import "server-only";
import { keyring } from "@/lib/crypto/keyring";
import { secretAad, type SecretOwnerType } from "@/lib/crypto/secret-store";
import { decryptSecret, encryptSecret } from "@/lib/crypto/secrets";
import { isControlPlaneConfigured } from "@/lib/env";
import { controlPlaneAdmin } from "@/lib/supabase/control-plane";
import { dataPlaneAdmin, listWorkerDataPlanes } from "@/lib/tenancy/resolve";
import { integrationAad } from "@/lib/whatsapp/config";

export type RotationResult = {
  current_version: number | null;
  rewrapped: number;
  skipped_missing_key: number;
  failed: number;
  remaining: boolean;
};

/**
 * Re-encrypts every stored secret that is not on the current key version.
 * Decrypts with the old key (from SECRETS_PREVIOUS_KEYS), encrypts with the
 * current one, and swaps only if nobody changed the row meanwhile. Plaintext
 * stays in memory for the length of one swap and is never logged.
 */
// Logs which secret failed and why. Never the ciphertext or plaintext.
function logFailure(where: string, err: unknown) {
  const message = err instanceof Error ? err.message : typeof err === "object" && err && "message" in err ? String((err as { message: unknown }).message) : String(err);
  console.error(JSON.stringify({ level: "error", msg: "secret rotation failed", where, error: message }));
}

export async function rotateSecrets({ budgetMs = 40_000 } = {}): Promise<RotationResult> {
  const k = keyring();
  const out: RotationResult = { current_version: k?.current.version ?? null, rewrapped: 0, skipped_missing_key: 0, failed: 0, remaining: false };
  if (!k) return out;
  const deadline = Date.now() + budgetMs;
  const rewrap = (ciphertext: string, version: number, aad: string): string | null => {
    const old = k.keyFor(version);
    if (!old) return null;
    return encryptSecret(decryptSecret(ciphertext, old, aad), k.current.key, aad);
  };

  if (isControlPlaneConfigured()) {
    const cp = controlPlaneAdmin();
    const { data, error } = await cp.rpc("cp_stale_secrets", { p_current_version: k.current.version, p_limit: 200 });
    if (error) throw new Error(`stale secret list failed: ${error.message}`);
    for (const s of (data ?? []) as { id: string; owner_type: SecretOwnerType; owner_id: string | null; name: string; ciphertext: string; key_version: number }[]) {
      if (Date.now() > deadline) { out.remaining = true; break; }
      try {
        const next = rewrap(s.ciphertext, s.key_version, secretAad(s.owner_type, s.owner_id, s.name));
        if (!next) { out.skipped_missing_key++; continue; }
        const { data: ok, error: e } = await cp.rpc("cp_rewrap_secret", { p_id: s.id, p_old_version: s.key_version, p_ciphertext: next, p_new_version: k.current.version });
        if (e) throw e;
        if (ok) out.rewrapped++;
      } catch (err) { out.failed++; logFailure(`control-plane:${s.id}`, err); }
    }
  }

  for (const dp of await listWorkerDataPlanes()) {
    if (Date.now() > deadline) { out.remaining = true; break; }
    try {
      const admin = await dataPlaneAdmin(dp);
      const { data, error } = await admin.rpc("stale_integration_secrets", { p_current_version: k.current.version, p_limit: 200 });
      if (error) throw error;
      for (const s of (data ?? []) as { tenant_id: string; name: string; ciphertext: string; key_version: number }[]) {
        if (Date.now() > deadline) { out.remaining = true; break; }
        try {
          const next = rewrap(s.ciphertext, s.key_version, integrationAad(s.tenant_id, s.name));
          if (!next) { out.skipped_missing_key++; continue; }
          const { data: ok, error: e } = await admin.rpc("rewrap_integration_secret", {
            p_tenant: s.tenant_id, p_name: s.name, p_old_version: s.key_version, p_ciphertext: next, p_new_version: k.current.version,
          });
          if (e) throw e;
          if (ok) out.rewrapped++;
        } catch (err) { out.failed++; logFailure(`data-plane:${dp.id}:${s.tenant_id}:${s.name}`, err); }
      }
    } catch (err) { out.failed++; logFailure(`data-plane:${dp.id}`, err); }
  }
  return out;
}
