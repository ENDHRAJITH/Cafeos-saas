import "server-only";
import type { StaffContext } from "@/lib/auth/tenant";
import { staffBranches, type BranchOption } from "@/lib/inventory/server";
import { localToday, parseRange, type DateRange } from "@/domain/reports/reports";
import { requestTime } from "@/lib/utils";

export type ReportKind = "sales" | "items" | "hours" | "staff" | "profit";

export type ReportScope = {
  range: DateRange; today: string; timezone: string; currency: string;
  branches: BranchOption[]; branchId: string | null;
};

/** Reads the filters (?preset / ?from&to / ?branch) against what this staff member may see. */
export async function reportScope(ctx: StaffContext, sp: Record<string, string | string[] | undefined>): Promise<ReportScope> {
  const [{ data: profile }, branches] = await Promise.all([
    ctx.db.from("business_profile").select("timezone, currency").eq("tenant_id", ctx.tenant.id).maybeSingle<{ timezone: string | null; currency: string | null }>(),
    staffBranches(ctx),
  ]);
  const timezone = profile?.timezone || "Asia/Kolkata";
  const today = localToday(new Date(requestTime()), timezone);
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const range = parseRange({ preset: one(sp.preset), from: one(sp.from), to: one(sp.to) }, today);
  const b = one(sp.branch);
  const branchId = b && branches.some((x) => x.id === b) ? b : null;
  return { range, today, timezone, currency: profile?.currency || "INR", branches, branchId };
}

export type ReportResult<T> = { ok: true; data: T } | { ok: false; message: string; notInPlan?: boolean };

/** Runs public.report (the database checks permission, plan and branch access again). */
export async function runReport<T>(ctx: StaffContext, kind: ReportKind, scope: Pick<ReportScope, "range" | "branchId">): Promise<ReportResult<T>> {
  const { data, error } = await ctx.db.rpc("report", {
    p_tenant: ctx.tenant.id, p_kind: kind, p_branch: scope.branchId, p_from: scope.range.from, p_to: scope.range.to,
  });
  if (!error) return { ok: true, data: data as T };
  if (error.hint === "not_in_plan") return { ok: false, notInPlan: true, message: "This report is not included in your plan." };
  if (error.code === "42501") return { ok: false, message: "You don't have permission to see this report." };
  if (error.code === "23514") return { ok: false, message: error.message };
  console.error(JSON.stringify({ level: "error", msg: "report failed", kind, code: error.code, error: error.message }));
  return { ok: false, message: "The report could not be loaded. Please try again." };
}

/** Query string for links that keep the current filters. */
export function scopeQuery(scope: Pick<ReportScope, "range" | "branchId">, extra: Record<string, string> = {}): string {
  const q = new URLSearchParams(extra);
  if (scope.range.preset === "custom") { q.set("from", scope.range.from); q.set("to", scope.range.to); }
  else q.set("preset", scope.range.preset);
  if (scope.branchId) q.set("branch", scope.branchId);
  return q.toString();
}

/** Shapes of public.report results. */
export type SalesReport = {
  orders: number; cancelled: number; cancelled_minor: number; items_sold: number; subtotal_minor: number; discount_minor: number;
  coupon_minor: number; points_minor: number; tax_minor: number; charges_minor: number; total_minor: number; net_minor: number;
  unpaid_minor: number; customers: number;
  by_day: { day: string; orders: number; total_minor: number }[];
  by_source: Record<string, { orders: number; total_minor: number }>;
  by_type: Record<string, { orders: number; total_minor: number }>;
  by_payment: Record<string, { count: number; amount_minor: number }>;
  by_branch: { branch_id: string; name: string; orders: number; total_minor: number }[];
};
export type ItemsReport = {
  revenue_minor: number;
  items: { product_id: string; name: string; category: string | null; qty: number; revenue_minor: number; share_bps: number }[];
  categories: { name: string; qty: number; revenue_minor: number }[];
  variants: { name: string; variant: string; qty: number; revenue_minor: number }[];
};
export type HoursReport = {
  cells: { dow: number; hour: number; orders: number; total_minor: number }[];
  by_hour: { hour: number; orders: number; total_minor: number }[];
  by_dow: { dow: number; orders: number; total_minor: number }[];
};
export type StaffReport = {
  staff: { name: string; role: string | null; pos_orders: number; pos_total_minor: number; cancelled: number; discount_minor: number;
    collected: Record<string, number>; collected_minor: number }[];
  qr_orders: number; qr_total_minor: number;
};
export type ProfitReport = {
  net_sales_minor: number; tax_minor: number; food_cost_minor: number; uncosted_lines: number; uncosted_wastage: number; wastage_minor: number;
  purchases_minor: number; expenses_minor: number; expenses: { category: string; amount_minor: number }[];
};
