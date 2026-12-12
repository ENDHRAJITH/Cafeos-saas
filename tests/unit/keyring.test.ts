import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { parseKeyring } from "@/domain/tenancy/keyring";

const k = () => randomBytes(32).toString("base64");

describe("parseKeyring", () => {
  it("returns null without a valid current key", () => {
    expect(parseKeyring(undefined, "1", undefined)).toBeNull();
    expect(parseKeyring(randomBytes(16).toString("base64"), "1", undefined)).toBeNull();
  });

  it("resolves current and previous keys by version", () => {
    const cur = k(), v1 = k(), v2 = k();
    const r = parseKeyring(cur, "3", `1:${v1}, 2:${v2}`)!;
    expect(r.current).toEqual({ version: 3, key: cur });
    expect(r.keyFor(3)).toBe(cur);
    expect(r.keyFor(1)).toBe(v1);
    expect(r.keyFor(2)).toBe(v2);
    expect(r.keyFor(4)).toBeNull();
    expect(r.versions).toEqual([1, 2, 3]);
  });

  it("defaults a bad version to 1", () => {
    expect(parseKeyring(k(), "abc", undefined)!.current.version).toBe(1);
  });

  it("rejects malformed previous keys", () => {
    expect(() => parseKeyring(k(), "2", "oops")).toThrow(/1:<base64>/);
    expect(() => parseKeyring(k(), "2", `2:${k()}`)).toThrow(/current key version/);
    expect(() => parseKeyring(k(), "2", "1:c2hvcnQ=")).toThrow(/32-byte/);
  });
});
