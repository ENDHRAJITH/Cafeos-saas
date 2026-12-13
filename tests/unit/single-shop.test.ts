import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FEATURE_KEYS } from "@/domain/plans/features";
import { SLUG_PATTERN as APP_SLUG_PATTERN, slugify as appSlugify } from "@/domain/tenancy/host";
import { brandStyle, contrastWithWhite, isUsableBrandColor } from "@/lib/branding";
import { OUT_DIR, buildBundles } from "../../scripts/build-sql-bundle.mjs";
import { ALL_FEATURES, NO_LIMITS, SLUG_PATTERN, normalizeSupabaseUrl, slugify, vercelEnv } from "../../scripts/lib/shop.mjs";

describe("setup-shop helpers", () => {
  it("turns on every feature the app knows about", () => {
    expect([...ALL_FEATURES].sort()).toEqual([...FEATURE_KEYS].sort());
  });

  it("sets no limits, so branches, staff, items and tables are unlimited", () => {
    expect(NO_LIMITS).toEqual({});
  });

  it("makes the same slugs as the app", () => {
    expect(SLUG_PATTERN.source).toBe(APP_SLUG_PATTERN.source);
    for (const name of ["Café Mocha & Co.", "  Chai Point 2 ", "Ünïcode Bäckerei"]) expect(slugify(name)).toBe(appSlugify(name));
  });

  it("accepts only https Supabase URLs and drops any path", () => {
    expect(normalizeSupabaseUrl("https://abc.supabase.co/")).toBe("https://abc.supabase.co");
    expect(() => normalizeSupabaseUrl("http://abc.supabase.co")).toThrow();
  });

  it("never prints the Supabase keys it was given", () => {
    const rows = vercelEnv({ tenantId: "t", slug: "s", name: "n", supabaseUrl: "https://x.supabase.co", appUrl: "https://a.vercel.app", cronSecret: "c", encryptionKey: "e" });
    const keys = Object.fromEntries(rows);
    expect(keys.DEDICATED_DATA_PLANE_SERVICE_ROLE_KEY).toMatch(/^</);
    expect(keys.DEDICATED_DATA_PLANE_ANON_KEY).toMatch(/^</);
    expect(keys.DEDICATED_TENANT_ID).toBe("t");
  });
});

describe("brand colour", () => {
  it("accepts dark colours that keep white text readable", () => {
    expect(isUsableBrandColor("#175636")).toBe(true);
    expect(isUsableBrandColor("#7b1fa2")).toBe(true);
    expect(contrastWithWhite("#000000")).toBeCloseTo(21, 0);
  });

  it("rejects light or malformed colours", () => {
    for (const c of ["#ffeb3b", "#ffffff", "#abc", "red", "", null, undefined, "#17563g"]) expect(isUsableBrandColor(c)).toBe(false);
  });

  it("only produces CSS for usable colours", () => {
    expect(brandStyle("#ffffff")).toBeUndefined();
    expect(brandStyle("#175636")).toMatchObject({ "--color-primary": "#175636" });
  });
});

describe("copy-paste SQL files", () => {
  it("are up to date with the migrations (run npm run build:sql)", async () => {
    for (const [name, text] of Object.entries(await buildBundles())) {
      expect(await readFile(path.join(OUT_DIR, name), "utf8"), name).toBe(text);
    }
  });
});
