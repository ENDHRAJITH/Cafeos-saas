import { NextResponse, type NextRequest } from "next/server";
import { loadStaffContext } from "@/lib/auth/tenant";
import { reportScope, runReport, type HoursReport, type ItemsReport, type ProfitReport, type ReportKind, type SalesReport, type StaffReport } from "@/lib/reports/server";
import { DAY_NAMES, ORDER_TYPE_LABEL, PAYMENT_LABEL, SOURCE_LABEL, hourLabel, rupees, toCsv } from "@/domain/reports/reports";

const KINDS: ReportKind[] = ["sales", "items", "hours", "staff", "profit"];

/** CSV download of one report. Same checks as the pages: staff session, permission, plan, branch (again in SQL). */
export async function GET(req: NextRequest, { params }: { params: Promise<{ tenant: string }> }) {
  const { tenant: slug } = await params;
  const gate = await loadStaffContext(slug);
  if (gate.kind !== "ok") return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const ctx = gate.ctx;
  const sp = Object.fromEntries(req.nextUrl.searchParams.entries());
  const kind = KINDS.find((k) => k === sp.kind);
  if (!kind) return NextResponse.json({ error: "unknown report" }, { status: 400 });
  if (!ctx.can(kind === "profit" ? "reports.financial" : "reports.view")) return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const scope = await reportScope(ctx, sp);
  const res = await runReport<unknown>(ctx, kind, scope);
  if (!res.ok) return NextResponse.json({ error: res.message }, { status: res.notInPlan ? 402 : 400 });

  let csv: string;
  switch (kind) {
    case "sales": {
      const r = res.data as SalesReport;
      const rows: unknown[][] = r.by_day.map((d) => ["day", d.day, d.orders, rupees(d.total_minor)]);
      for (const [k, v] of Object.entries(r.by_source)) rows.push(["channel", SOURCE_LABEL[k] ?? k, v.orders, rupees(v.total_minor)]);
      for (const [k, v] of Object.entries(r.by_type)) rows.push(["order type", ORDER_TYPE_LABEL[k] ?? k, v.orders, rupees(v.total_minor)]);
      for (const [k, v] of Object.entries(r.by_payment)) rows.push(["payment", PAYMENT_LABEL[k] ?? k, v.count, rupees(v.amount_minor)]);
      rows.push(["total", "item value", "", rupees(r.subtotal_minor)], ["total", "discounts", "", rupees(r.discount_minor)],
        ["total", "tax", "", rupees(r.tax_minor)], ["total", "sales", r.orders, rupees(r.total_minor)], ["total", "unpaid", "", rupees(r.unpaid_minor)]);
      csv = toCsv(["section", "name", "orders/count", "amount"], rows);
      break;
    }
    case "items": {
      const r = res.data as ItemsReport;
      csv = toCsv(["item", "category", "quantity", "revenue", "share %"], r.items.map((i) => [i.name, i.category ?? "", i.qty, rupees(i.revenue_minor), (i.share_bps / 100).toFixed(2)]));
      break;
    }
    case "hours": {
      const r = res.data as HoursReport;
      csv = toCsv(["day", "hour", "orders", "sales"], [...r.cells].sort((a, b) => a.dow - b.dow || a.hour - b.hour)
        .map((c) => [DAY_NAMES[c.dow], hourLabel(c.hour), c.orders, rupees(c.total_minor)]));
      break;
    }
    case "staff": {
      const r = res.data as StaffReport;
      csv = toCsv(["staff", "role", "pos bills", "billed", "discounts", "cancelled", "collected"],
        r.staff.map((s) => [s.name, s.role ?? "", s.pos_orders, rupees(s.pos_total_minor), rupees(s.discount_minor), s.cancelled, rupees(s.collected_minor)]));
      break;
    }
    case "profit": {
      const r = res.data as ProfitReport;
      const gross = r.net_sales_minor - r.food_cost_minor;
      csv = toCsv(["line", "amount"], [["net sales", rupees(r.net_sales_minor)], ["food cost", rupees(r.food_cost_minor)], ["gross profit", rupees(gross)],
        ["wastage", rupees(r.wastage_minor)], ...r.expenses.map((e) => [`expense: ${e.category}`, rupees(e.amount_minor)]),
        ["profit", rupees(gross - r.wastage_minor - r.expenses_minor)]]);
      break;
    }
  }
  const name = `${slug}-${kind}-${scope.range.from}-to-${scope.range.to}.csv`;
  return new NextResponse(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${name}"`,
      "cache-control": "private, no-store",
    },
  });
}
