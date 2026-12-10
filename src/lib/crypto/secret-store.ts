import "server-only";
import { controlPlaneAdmin } from "@/lib/supabase/control-plane";
import { controlPlaneEnv } from "@/lib/env";
import { decryptSecret, encryptSecret } from "./secrets";

export type SecretOwnerType = "data_plane" | "tenant_integration" | "platform";

/** Encrypts and stores a secret; returns its id. Plaintext never reaches the database. */
export async function putSecret(ownerType: SecretOwnerType, ownerId: string | null, name: string, plaintext: string) {
  const e = controlPlaneEnv();
  const aad = `${ownerType}:${ownerId ?? "-"}:${name}`;
  const { data, error } = await controlPlaneAdmin().rpc("cp_put_secret", {
    p_owner_type: ownerType,
    p_owner_id: ownerId,
    p_name: name,
    p_ciphertext: encryptSecret(plaintext, e.secretsKey, aad),
    p_key_version: e.secretsKeyVersion,
  });
  if (error) throw new Error(`failed to store secret: ${error.message}`);
  return data as string;
}

export async function getSecret(id: string, ownerType: SecretOwnerType, ownerId: string | null, name: string) {
  const { data, error } = await controlPlaneAdmin().rpc("cp_get_secret", { p_id: id });
  if (error) throw new Error(`failed to read secret: ${error.message}`);
  if (!data) throw new Error("secret not found");
  // The AAD binds ciphertext to its owner: a ciphertext copied onto another owner fails to decrypt.
  return decryptSecret(data as string, controlPlaneEnv().secretsKey, `${ownerType}:${ownerId ?? "-"}:${name}`);
}
