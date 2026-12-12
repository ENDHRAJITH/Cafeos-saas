/** Pure keyring parsing for secret encryption keys (see src/lib/crypto/keyring.ts). */
export type Keyring = { current: { version: number; key: string }; keyFor: (version: number) => string | null; versions: number[] };

const is32 = (b64: string) => /^[A-Za-z0-9+/]+={0,2}$/.test(b64) && Buffer.from(b64, "base64").length === 32;

export function parseKeyring(current: string | undefined, version: string | undefined, previous: string | undefined): Keyring | null {
  if (!current || !is32(current)) return null;
  const v = Number(version ?? 1);
  const cur = { version: Number.isInteger(v) && v > 0 ? v : 1, key: current };
  const old = new Map<number, string>();
  for (const part of (previous ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const m = /^(\d+):(.+)$/.exec(part);
    if (!m) throw new Error("SECRETS_PREVIOUS_KEYS must look like 1:<base64>,2:<base64>");
    const n = Number(m[1]);
    if (n === cur.version) throw new Error("SECRETS_PREVIOUS_KEYS must not repeat the current key version");
    if (!is32(m[2])) throw new Error(`SECRETS_PREVIOUS_KEYS version ${n} is not a 32-byte base64 key`);
    old.set(n, m[2]);
  }
  return {
    current: cur,
    keyFor: (n) => (n === cur.version ? cur.key : old.get(n) ?? null),
    versions: [cur.version, ...old.keys()].sort((a, b) => a - b),
  };
}
