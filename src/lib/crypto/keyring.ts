import "server-only";
import { parseKeyring, type Keyring } from "@/domain/tenancy/keyring";

/**
 * Encryption keys for stored secrets.
 *   SECRETS_ENCRYPTION_KEY       current key (base64, 32 bytes), used for every new encryption
 *   SECRETS_KEY_VERSION          its version number (default 1)
 *   SECRETS_PREVIOUS_KEYS        older keys still needed to decrypt, "1:<base64>,2:<base64>"
 * Rotation: add the old key to SECRETS_PREVIOUS_KEYS, set the new key and a higher
 * version, deploy, run "Rotate secrets" (re-encrypts everything), then drop the old key.
 */
export function keyring(): Keyring | null {
  return parseKeyring(process.env.SECRETS_ENCRYPTION_KEY, process.env.SECRETS_KEY_VERSION, process.env.SECRETS_PREVIOUS_KEYS);
}
