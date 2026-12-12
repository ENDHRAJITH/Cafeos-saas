import "server-only";
import { controlPlaneAdmin } from "@/lib/supabase/control-plane";
import { controlPlaneEnv } from "@/lib/env";
import { keyring } from "./keyring";
import { decryptSecret, encryptSecret } from "./secrets";

export type SecretOwnerType = "data_plane" | "tenant_integration" | "platform";

export const secretAad = (ownerType: SecretOwnerType, ownerId: string | null, name: string) => `${ownerType}:${ownerId ?? "-"}:${name}`;

function ring() {
  controlPlaneEnv(); // throws in a deployment without a control plane
  const k = keyring();
  if (!k) throw new Error("SECRETS_ENCRYPTION_KEY is not configured");
  return k;
}

/** Encrypts and stores a secret; returns its id. Plaintext never reaches the database. */
export async function putSecret(ownerType: SecretOwnerType, ownerId: string | null, name: string, plaintext: string) {
  const k = ring();
  const { data, error } = await controlPlaneAdmin().rpc("cp_put_secret", {
    p_owner_type: ownerType,
    p_owner_id: ownerId,
    p_name: name,
    p_ciphertext: encryptSecret(plaintext, k.current.key, secretAad(ownerType, ownerId, name)),
    p_key_version: k.current.version,
  });
  if (error) throw new Error(`failed to store secret: ${error.message}`);
  return data as string;
}

export async function getSecret(id: string, ownerType: SecretOwnerType, ownerId: string | null, name: string) {
  const k = ring();
  const { data, error } = await controlPlaneAdmin().rpc("cp_get_secret_v2", { p_id: id });
  if (error) throw new Error(`failed to read secret: ${error.message}`);
  const row = (data as { ciphertext: string; key_version: number }[] | null)?.[0];
  if (!row) throw new Error("secret not found");
  const key = k.keyFor(row.key_version);
  if (!key) throw new Error(`secret is encrypted with key version ${row.key_version}, which is not in SECRETS_PREVIOUS_KEYS`);
  // The AAD binds ciphertext to its owner: a ciphertext copied onto another owner fails to decrypt.
  return decryptSecret(row.ciphertext, key, secretAad(ownerType, ownerId, name));
}
