import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isValidSlug, resolveHost, slugify } from "@/domain/tenancy/host";
import { hasPermission, PERMISSIONS } from "@/domain/rbac/permissions";
import { decryptSecret, encryptSecret } from "@/lib/crypto/secrets";

describe("tenant host resolution", () => {
  const root = "cafeos.com";
  it("routes platform, subdomain and custom hosts", () => {
    expect(resolveHost("cafeos.com", root)).toEqual({ kind: "platform" });
    expect(resolveHost("www.cafeos.com", root)).toEqual({ kind: "platform" });
    expect(resolveHost("cafe-a.cafeos.com", root)).toEqual({ kind: "subdomain", slug: "cafe-a" });
    expect(resolveHost("CAFE-A.cafeos.com.", root)).toEqual({ kind: "subdomain", slug: "cafe-a" });
    expect(resolveHost("order.cafe-a.in", root)).toEqual({ kind: "custom", hostname: "order.cafe-a.in" });
    expect(resolveHost("localhost:3000", root)).toEqual({ kind: "platform" });
  });
  it("does not treat nested or invalid subdomains as tenants", () => {
    expect(resolveHost("a.b.cafeos.com", root)).toEqual({ kind: "platform" });
    expect(resolveHost("x_y.cafeos.com", root)).toEqual({ kind: "platform" });
    expect(resolveHost("evilcafeos.com", root)).toEqual({ kind: "custom", hostname: "evilcafeos.com" });
  });
  it("validates and suggests slugs", () => {
    expect(isValidSlug("cafe-a")).toBe(true);
    expect(isValidSlug("-cafe")).toBe(false);
    expect(isValidSlug("ab")).toBe(false);
    expect(slugify("Café Mocha & Co.")).toBe("cafe-mocha-and-co");
  });
});

describe("RBAC", () => {
  it("TypeScript permission list matches the database catalogue", () => {
    // Every migration that adds to the catalogue: "insert into public.permissions ... on conflict (key)".
    const dir = path.join(__dirname, "../../supabase/tenant/migrations");
    const keys = readdirSync(dir).filter((f) => f.endsWith(".sql")).flatMap((f) => {
      const sql = readFileSync(path.join(dir, f), "utf8");
      const start = sql.indexOf("insert into public.permissions");
      if (start < 0) return [];
      const block = sql.slice(start, sql.indexOf("on conflict (key)", start));
      return [...block.matchAll(/\('([a-z_]+\.[a-z_]+)'/g)].map((m) => m[1]);
    }).sort();
    expect([...PERMISSIONS].sort()).toEqual(keys);
  });
  it("owners have every permission; others only granted ones", () => {
    expect(hasPermission({ isOwner: true, granted: new Set() }, "audit.view")).toBe(true);
    expect(hasPermission({ isOwner: false, granted: new Set(["kitchen.view"]) }, "kitchen.view")).toBe(true);
    expect(hasPermission({ isOwner: false, granted: new Set(["kitchen.view"]) }, "payments.view")).toBe(false);
  });
});

describe("secret encryption", () => {
  const key = Buffer.alloc(32, 7).toString("base64");
  it("round-trips and uses a fresh IV each time", () => {
    const a = encryptSecret("sk_live_123", key, "data_plane:x:service_role_key");
    const b = encryptSecret("sk_live_123", key, "data_plane:x:service_role_key");
    expect(a).not.toEqual(b);
    expect(decryptSecret(a, key, "data_plane:x:service_role_key")).toBe("sk_live_123");
  });
  it("rejects tampering, wrong key and ciphertext moved to another owner", () => {
    const env = encryptSecret("secret", key, "owner:a");
    const raw = Buffer.from(env, "base64"); raw[raw.length - 1] ^= 1;
    expect(() => decryptSecret(raw.toString("base64"), key, "owner:a")).toThrow();
    expect(() => decryptSecret(env, Buffer.alloc(32, 8).toString("base64"), "owner:a")).toThrow();
    expect(() => decryptSecret(env, key, "owner:b")).toThrow();
  });
});
