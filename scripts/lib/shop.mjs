// Pure helpers for scripts/setup-shop.mjs (kept separate so they can be unit tested).
import { createHash, randomBytes } from "node:crypto";

/**
 * Every feature, so a single-shop install has the whole product. Must list the
 * keys of FEATURES in src/domain/plans/features.ts (a unit test checks this).
 */
export const ALL_FEATURES = [
  "qr_ordering", "pos", "orders", "menu", "tables", "basic_reports", "kitchen_display", "inventory", "recipes",
  "suppliers", "expenses", "crm", "loyalty", "whatsapp", "advanced_reports", "staff_management", "multi_branch",
  "custom_domain", "advanced_permissions", "chatwoot", "n8n", "ai_assistant", "priority_support",
];

/** No limit keys = unlimited branches, staff, menu items and tables. */
export const NO_LIMITS = {};
export const SINGLE_SHOP_PLAN = "single_shop";

export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$/;

export function slugify(name) {
  return name.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/g, "");
}

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** https://<ref>.supabase.co, without a trailing slash. */
export function normalizeSupabaseUrl(url) {
  const u = new URL(url.trim());
  if (u.protocol !== "https:") throw new Error("The Supabase URL must start with https://");
  return u.origin;
}

export function migrationChecksum(sql) {
  return createHash("sha256").update(sql).digest("hex");
}

/** A random secret for CRON_SECRET / SECRETS_ENCRYPTION_KEY (base64, 32 bytes). */
export function newSecret() {
  return randomBytes(32).toString("base64");
}

/**
 * The Vercel environment variables for this shop. Supabase keys are left as
 * instructions: the script never prints keys it was given.
 */
export function vercelEnv({ tenantId, slug, name, supabaseUrl, appUrl, cronSecret, encryptionKey }) {
  return [
    ["APP_URL", appUrl],
    ["DEDICATED_TENANT_ID", tenantId],
    ["DEDICATED_TENANT_SLUG", slug],
    ["DEDICATED_TENANT_NAME", name],
    ["DEDICATED_DATA_PLANE_URL", supabaseUrl],
    ["DEDICATED_DATA_PLANE_ANON_KEY", "<Supabase > Project Settings > API Keys > anon public>"],
    ["DEDICATED_DATA_PLANE_SERVICE_ROLE_KEY", "<Supabase > Project Settings > API Keys > service_role (mark Sensitive)>"],
    ["CRON_SECRET", cronSecret],
    ["SECRETS_ENCRYPTION_KEY", encryptionKey],
  ];
}
