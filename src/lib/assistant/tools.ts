import "server-only";
import type Anthropic from "@anthropic-ai/sdk";
import type { z } from "zod";
import type { StaffContext } from "@/lib/auth/tenant";
import type { Permission } from "@/domain/rbac/permissions";
import { runReport, type HoursReport } from "@/lib/reports/server";
import { staffBranches } from "@/lib/inventory/server";
import { DAY_NAMES } from "@/domain/reports/reports";
import {
  CustomersInput, EmptyInput, MenuInput, OrdersInput, ReportInput, inputProblem, maskPhone, shapeForModel, spanDays,
} from "@/domain/assistant/assistant";

/**
 * The assistant's tools. Every one is READ-ONLY and runs through the asking
 * staff member's own database session (`ctx.db`), so RLS, branch access and
 * plan features apply exactly as in the app. A tool is offered to the model only
 * when the staff member has its permission, and is checked again when it runs.
 */
export type ToolOutcome = { ok: true; data: unknown } | { ok: false; error: string };

type ToolDef<S extends z.ZodType> = {
  name: string;
  label: string; // shown to the user while the tool runs
  permission: Permission;
  schema: S;
  definition: Omit<Anthropic.Beta.BetaTool, "name">;
  run: (ctx: StaffContext, input: z.infer<S>) => Promise<ToolOutcome>;
};

const strictObject = (properties: Record<string, unknown>, required: string[]) =>
  ({ type: "object" as const, properties, required, additionalProperties: false });

const dateProp = (what: string) => ({ type: "string", description: `${what} (YYYY-MM-DD, business local date)` });

const getReport: ToolDef<typeof ReportInput> = {
  name: "get_report",
  label: "Reading your reports",
  permission: "reports.view",
  schema: ReportInput,
  definition: {
    description:
      "Business report computed from real orders, payments, stock and expenses. kind: 'sales' (totals, by day, by source, " +
      "by order type, by payment method, by branch), 'items' (best sellers, categories, variants), 'hours' (orders by hour " +
      "of day and by weekday, business local time), 'staff' (POS bills per biller, payments collected per staff), " +
      "'profit' (net sales, food cost from recipes, wastage, expenses; needs the financial reports permission). " +
      "Range is inclusive and at most 366 days. Money is in rupees.",
    input_schema: strictObject({
      kind: { type: "string", enum: ["sales", "items", "hours", "staff", "profit"] },
      from: dateProp("First day"),
      to: dateProp("Last day"),
      branch_id: { type: ["string", "null"], description: "A branch id from the context, or null for all branches you can see" },
    }, ["kind", "from", "to", "branch_id"]),
  },
  async run(ctx, input) {
    if (input.kind === "profit" && !ctx.can("reports.financial")) return { ok: false, error: "This staff member cannot see profit figures." };
    const days = spanDays(input.from, input.to);
    if (!(days >= 1 && days <= 366)) return { ok: false, error: "The range must be 1 to 366 days and from must not be after to." };
    if (input.branch_id && !(await staffBranches(ctx)).some((b) => b.id === input.branch_id)) {
      return { ok: false, error: "Unknown branch id." };
    }
    const res = await runReport<unknown>(ctx, input.kind, { range: { from: input.from, to: input.to, preset: "custom" }, branchId: input.branch_id });
    if (!res.ok) return { ok: false, error: res.message };
    let data = res.data;
    if (input.kind === "hours") {
      const h = data as HoursReport;
      data = {
        by_hour: h.by_hour.map((r) => ({ hour: `${r.hour}:00`, orders: r.orders, total_minor: r.total_minor })),
        by_weekday: h.by_dow.map((r) => ({ day: DAY_NAMES[r.dow] ?? r.dow, orders: r.orders, total_minor: r.total_minor })),
      };
    }
    return { ok: true, data: { range: { from: input.from, to: input.to }, ...(shapeForModel(data) as object) } };
  },
};

const listOrders: ToolDef<typeof OrdersInput> = {
  name: "list_orders",
  label: "Looking at orders",
  permission: "orders.view",
  schema: OrdersInput,
  definition: {
    description: "Recent orders (newest first) between two business dates, optionally with one status. Money is in rupees.",
    input_schema: strictObject({
      status: { type: ["string", "null"], enum: ["pending_payment", "confirmed", "preparing", "ready", "completed", "cancelled", null] },
      from: dateProp("First day"),
      to: dateProp("Last day"),
      limit: { type: "integer", description: "1 to 30" },
    }, ["status", "from", "to", "limit"]),
  },
  async run(ctx, input) {
    const days = spanDays(input.from, input.to);
    if (!(days >= 1 && days <= 92)) return { ok: false, error: "The range must be 1 to 92 days." };
    let q = ctx.db.from("orders")
      .select("order_number, business_date, status, payment_status, source, order_type, customer_name, total_minor, discount_minor, cancel_reason, placed_at, branches ( name )")
      .eq("tenant_id", ctx.tenant.id).gte("business_date", input.from).lte("business_date", input.to)
      .order("placed_at", { ascending: false }).limit(input.limit);
    if (input.status) q = q.eq("status", input.status);
    if (ctx.branchIds) q = q.in("branch_id", ctx.branchIds);
    const { data, error } = await q;
    if (error) return { ok: false, error: "Orders could not be loaded." };
    return { ok: true, data: { orders: shapeForModel(data ?? []) } };
  },
};

const lowStock: ToolDef<typeof EmptyInput> = {
  name: "low_stock",
  label: "Checking stock",
  permission: "inventory.view",
  schema: EmptyInput,
  definition: {
    description: "Ingredients at or below their minimum stock level, per branch, with the reorder quantity and last cost (rupees per unit).",
    input_schema: strictObject({}, []),
  },
  async run(ctx) {
    let q = ctx.db.from("ingredient_stock")
      .select("quantity, branches ( name ), ingredients!inner ( name, min_stock, reorder_qty, last_cost_minor, is_active, deleted_at, units ( code ) )")
      .eq("tenant_id", ctx.tenant.id).eq("ingredients.is_active", true).is("ingredients.deleted_at", null).limit(500);
    if (ctx.branchIds) q = q.in("branch_id", ctx.branchIds);
    const { data, error } = await q.returns<{
      quantity: number; branches: { name: string } | null;
      ingredients: { name: string; min_stock: number | null; reorder_qty: number | null; last_cost_minor: number | null; units: { code: string } | null };
    }[]>();
    if (error) return { ok: false, error: "Stock could not be loaded." };
    const low = (data ?? [])
      .filter((r) => r.ingredients.min_stock !== null && Number(r.quantity) <= Number(r.ingredients.min_stock))
      .map((r) => ({
        ingredient: r.ingredients.name, branch: r.branches?.name ?? null, on_hand: Number(r.quantity), unit: r.ingredients.units?.code ?? null,
        min_stock: Number(r.ingredients.min_stock), reorder_qty: r.ingredients.reorder_qty === null ? null : Number(r.ingredients.reorder_qty),
        last_cost_minor: r.ingredients.last_cost_minor,
      }));
    return { ok: true, data: { low_stock: shapeForModel(low), checked: (data ?? []).length } };
  },
};

const menuItems: ToolDef<typeof MenuInput> = {
  name: "menu_items",
  label: "Reading the menu",
  permission: "menu.view",
  schema: MenuInput,
  definition: {
    description: "Menu items with category, base price (rupees), veg/non-veg, and whether each is available or featured.",
    input_schema: strictObject({ only_unavailable: { type: "boolean" } }, ["only_unavailable"]),
  },
  async run(ctx, input) {
    let q = ctx.db.from("products")
      .select("name, base_price_minor, food_type, is_available, is_featured, categories ( name )")
      .eq("tenant_id", ctx.tenant.id).is("deleted_at", null).order("sort_order").limit(200);
    if (input.only_unavailable) q = q.eq("is_available", false);
    const { data, error } = await q;
    if (error) return { ok: false, error: "The menu could not be loaded." };
    return { ok: true, data: { count: (data ?? []).length, items: shapeForModel(data ?? []) } };
  },
};

const customers: ToolDef<typeof CustomersInput> = {
  name: "customers",
  label: "Looking at customers",
  permission: "customers.view",
  schema: CustomersInput,
  definition: {
    description:
      "Customers by 'top_spenders', 'recent' (last order) or 'lapsed' (oldest last order first). Phone numbers are masked; " +
      "money in rupees.",
    input_schema: strictObject({
      sort: { type: "string", enum: ["top_spenders", "recent", "lapsed"] },
      limit: { type: "integer", description: "1 to 30" },
    }, ["sort", "limit"]),
  },
  async run(ctx, input) {
    let q = ctx.db.from("customers")
      .select("name, phone, total_orders, total_spent_minor, first_order_at, last_order_at")
      .eq("tenant_id", ctx.tenant.id).is("deleted_at", null).gt("total_orders", 0).limit(input.limit);
    q = input.sort === "top_spenders" ? q.order("total_spent_minor", { ascending: false })
      : q.order("last_order_at", { ascending: input.sort === "lapsed" });
    const { data, error } = await q.returns<{ name: string | null; phone: string | null; total_orders: number; total_spent_minor: number; first_order_at: string | null; last_order_at: string | null }[]>();
    if (error) return { ok: false, error: "Customers could not be loaded." };
    const rows = (data ?? []).map(({ phone, ...r }) => ({ ...r, phone_masked: maskPhone(phone) }));
    return { ok: true, data: { customers: shapeForModel(rows) } };
  },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ALL: ToolDef<any>[] = [getReport, listOrders, lowStock, menuItems, customers];

/** Tools this staff member may use, in a fixed order (stable for prompt caching). */
export function toolsFor(ctx: StaffContext) {
  return ALL.filter((t) => ctx.can(t.permission));
}

export function toolDefinitions(tools: ReturnType<typeof toolsFor>): Anthropic.Beta.BetaTool[] {
  return tools.map((t) => ({ name: t.name, ...t.definition, strict: true, eager_input_streaming: true }));
}

/** Validates the model's input, re-checks the permission and runs the tool. Never throws. */
export async function runTool(ctx: StaffContext, tools: ReturnType<typeof toolsFor>, name: string, input: unknown): Promise<ToolOutcome> {
  const tool = tools.find((t) => t.name === name);
  if (!tool) return { ok: false, error: `Unknown tool ${name}.` };
  if (!ctx.can(tool.permission)) return { ok: false, error: "Not allowed for this staff member." };
  const parsed = tool.schema.safeParse(input);
  if (!parsed.success) return { ok: false, error: `INVALID_INPUT: ${inputProblem(parsed.error)}` };
  try {
    return await tool.run(ctx, parsed.data);
  } catch (err) {
    console.error(JSON.stringify({ level: "error", msg: "assistant tool failed", tool: name, error: String(err) }));
    return { ok: false, error: "The tool failed. Try a different question." };
  }
}

export function toolLabel(name: string): string {
  return ALL.find((t) => t.name === name)?.label ?? "Working";
}
