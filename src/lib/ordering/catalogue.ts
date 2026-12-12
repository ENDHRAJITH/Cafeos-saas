import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { connection } from "next/server";
import { dataPlaneAdmin, isTenantOperational, resolveTenantBySlug, type TenantContext } from "@/lib/tenancy/resolve";
import { localNow } from "@/domain/ordering/clock";
import { buildMenu, type Menu, type RawCatalogue } from "@/domain/ordering/menu";
import type { CartSettings } from "@/domain/ordering/cart";

/**
 * Public (no-login) side of QR ordering. Customers have no database access:
 * everything here runs on the server with the data plane's service role and
 * is explicitly scoped to the tenant resolved from the URL and to the branch
 * the QR token belongs to. The token is the only customer input used to find
 * the table.
 */

export const QR_TOKEN_RE = /^[A-Za-z0-9_-]{22,64}$/;

export type ResolvedQr = {
  id: string;
  kind: "table" | "takeaway" | "counter";
  branchId: string;
  branchName: string;
  branchTimezone: string | null;
  tableId: string | null;
  tableLabel: string | null;
};

export type QrResolution =
  | { kind: "invalid" }
  | { kind: "closed"; name: string }
  | { kind: "inactive"; name: string }
  | { kind: "ok"; tenant: TenantContext; db: SupabaseClient; qr: ResolvedQr };

type QrRow = {
  id: string; kind: ResolvedQr["kind"]; branch_id: string; table_id: string | null;
  branches: { name: string; timezone: string | null; is_active: boolean; deleted_at: string | null } | null;
  restaurant_tables: { label: string; is_active: boolean } | null;
};

export async function resolveQr(slug: string, token: string): Promise<QrResolution> {
  await connection();   // always per request: menus, stock and opening hours change
  if (!QR_TOKEN_RE.test(token)) return { kind: "invalid" };
  const tenant = await resolveTenantBySlug(slug);
  if (!tenant) return { kind: "invalid" };
  if (!isTenantOperational(tenant) || !tenant.dataPlane) return { kind: "closed", name: tenant.displayName };
  const db = await dataPlaneAdmin(tenant.dataPlane);
  const { data: qr } = await db.from("qr_codes")
    .select("id, kind, branch_id, table_id, branches ( name, timezone, is_active, deleted_at ), restaurant_tables ( label, is_active )")
    .eq("tenant_id", tenant.id).eq("token", token).eq("is_active", true).maybeSingle<QrRow>();
  const branchOk = qr?.branches?.is_active && !qr.branches.deleted_at;
  const tableOk = qr && (qr.kind !== "table" || qr.restaurant_tables?.is_active);
  if (!qr || !branchOk || !tableOk) return { kind: "inactive", name: tenant.displayName };
  return {
    kind: "ok", tenant, db,
    qr: {
      id: qr.id, kind: qr.kind, branchId: qr.branch_id, branchName: qr.branches!.name, branchTimezone: qr.branches!.timezone,
      tableId: qr.table_id, tableLabel: qr.restaurant_tables?.label ?? null,
    },
  };
}

export type StoreFront = {
  businessName: string;
  currency: string;
  logoPath: string | null;
  acceptsOrders: boolean;
  /** Customers can pay to the business UPI ID after ordering (staff still confirm it). */
  upiEnabled: boolean;
  settings: CartSettings;
  menu: Menu;
};

function must<T>(res: { data: T | null; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`could not load ${what}: ${res.error.message}`);
  return res.data as T;
}

export async function loadStoreFront(db: SupabaseClient, tenantId: string, qr: ResolvedQr, now = new Date()): Promise<StoreFront> {
  const t = tenantId;
  const b = qr.branchId;
  const [profile, branchSettings, categories, products, variants, productAddons, addonGroups, addons, overrides, availability, taxes, hours, payments] =
    await Promise.all([
      db.from("business_profile").select("display_name, prices_include_tax, timezone, currency, logo_path").eq("tenant_id", t).maybeSingle(),
      db.from("branch_settings").select("accepts_qr_orders, accepts_takeaway, service_charge_bps").eq("tenant_id", t).eq("branch_id", b).maybeSingle(),
      db.from("categories").select("id, parent_id, name, description, sort_order").eq("tenant_id", t).eq("is_active", true).is("deleted_at", null),
      db.from("products").select("id, category_id, name, description, image_path, base_price_minor, food_type, is_available, is_featured, tax_setting_id, kitchen_station_id, sort_order")
        .eq("tenant_id", t).is("deleted_at", null),
      db.from("product_variants").select("id, product_id, name, price_minor, is_default, sort_order").eq("tenant_id", t).eq("is_active", true),
      db.from("product_addons").select("product_id, addon_group_id, sort_order").eq("tenant_id", t),
      db.from("addon_groups").select("id, name, min_select, max_select").eq("tenant_id", t).eq("is_active", true),
      db.from("addons").select("id, group_id, name, price_minor, food_type, sort_order").eq("tenant_id", t).eq("is_available", true),
      db.from("product_branch_overrides").select("product_id, price_override_minor, is_listed, is_available").eq("tenant_id", t).eq("branch_id", b),
      db.from("product_availability").select("product_id, category_id, weekdays, start_time, end_time, start_date, end_date")
        .eq("tenant_id", t).or(`branch_id.is.null,branch_id.eq.${b}`),
      db.from("tax_settings").select("id, rate_bps, is_default").eq("tenant_id", t).eq("is_active", true),
      db.from("business_hours").select("weekday, opens_at, closes_at, is_closed").eq("tenant_id", t).eq("branch_id", b),
      db.from("payment_settings").select("upi_enabled").eq("tenant_id", t).maybeSingle(),
    ]);

  type Profile = { display_name: string; prices_include_tax: boolean; timezone: string; currency: string; logo_path: string | null };
  type Settings = { accepts_qr_orders: boolean; accepts_takeaway: boolean; service_charge_bps: number };
  const p = must<Profile | null>(profile, "business profile");
  const s = must<Settings | null>(branchSettings, "branch settings");

  const raw: RawCatalogue = {
    categories: must(categories, "categories"),
    products: must(products, "products"),
    variants: must(variants, "sizes"),
    productAddons: must(productAddons, "add-ons"),
    addonGroups: must(addonGroups, "add-on groups"),
    addons: must(addons, "add-on options"),
    overrides: must(overrides, "branch overrides"),
    availability: must(availability, "availability"),
    taxes: must(taxes, "tax rates"),
    hours: must(hours, "business hours"),
  };
  const timezone = qr.branchTimezone || p?.timezone || "Asia/Kolkata";
  const menu = buildMenu(raw, localNow(now, timezone));
  const acceptsOrders = !!s && (qr.kind === "table" ? s.accepts_qr_orders : s.accepts_takeaway);

  return {
    businessName: p?.display_name ?? "",
    currency: p?.currency ?? "INR",
    logoPath: p?.logo_path ?? null,
    acceptsOrders,
    upiEnabled: must<{ upi_enabled: boolean } | null>(payments, "payment settings")?.upi_enabled ?? false,
    settings: { pricesIncludeTax: p?.prices_include_tax ?? false, serviceChargeBps: s?.service_charge_bps ?? 0 },
    menu,
  };
}

export function whereLabel(qr: ResolvedQr): string {
  return qr.kind === "table" ? `Table ${qr.tableLabel}` : qr.kind === "takeaway" ? "Takeaway" : "Counter";
}
