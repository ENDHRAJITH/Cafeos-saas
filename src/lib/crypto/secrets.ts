import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * AES-256-GCM envelope for secrets stored in the control plane (private.secrets).
 * Format: base64( iv[12] | authTag[16] | ciphertext ).
 * The database only ever stores ciphertext; the key lives in SECRETS_ENCRYPTION_KEY
 * (or a KMS in a future adapter). Key versions allow rotation.
 */
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

function keyBuffer(base64Key: string): Buffer {
  const key = Buffer.from(base64Key, "base64");
  if (key.length !== 32) throw new Error("encryption key must be 32 bytes");
  return key;
}

export function encryptSecret(plaintext: string, base64Key: string, aad = "cafeos"): string {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", keyBuffer(base64Key), iv);
  cipher.setAAD(Buffer.from(aad));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64");
}

export function decryptSecret(envelope: string, base64Key: string, aad = "cafeos"): string {
  const raw = Buffer.from(envelope, "base64");
  if (raw.length < IV_LENGTH + TAG_LENGTH + 1) throw new Error("malformed secret envelope");
  const iv = raw.subarray(0, IV_LENGTH);
  const tag = raw.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH);
  const ciphertext = raw.subarray(IV_LENGTH + TAG_LENGTH);
  const decipher = createDecipheriv("aes-256-gcm", keyBuffer(base64Key), iv);
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}
