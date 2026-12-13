import Link from "next/link";
import { Download } from "lucide-react";
import { SectionTabs } from "@/components/section-tabs";
import { Alert } from "@/components/ui/alert";
import { Card, CardContent } from "@/components/ui/card";
import { buttonVariants } from "@/components/ui/button";
import { RANGE_PRESETS, type RangePreset } from "@/domain/reports/reports";
import { scopeQuery, type ReportKind, type ReportScope } from "@/lib/reports/server";
import type { StaffContext } from "@/lib/auth/tenant";
import { cn } from "@/lib/utils";

const TABS: { key: ReportKind; label: string; path: string }[] = [
  { key: "sales", label: "Sales", path: "" },
  { key: "items", label: "Items", path: "/items" },
  { key: "hours", label: "Peak hours", path: "/hours" },
  { key: "staff", label: "Staff", path: "/staff" },
  { key: "profit", label: "Profit", path: "/profit" },
];

export function ReportsTabs({ slug, active, scope, ctx }: { slug: string; active: ReportKind; scope: ReportScope; ctx: StaffContext }) {
  const q = scopeQuery(scope);
  const tabs = TABS.filter((t) => t.key !== "profit" || ctx.can("reports.financial"))
    .map((t) => ({ key: t.key, href: `/t/${slug}/reports${t.path}?${q}`, label: t.label }));
  return <SectionTabs label="Report sections" active={active} tabs={tabs} />;
}

/** Date presets, custom range and branch: a plain GET form, so every view is a shareable URL. */
export function ReportFilters({ slug, kind, scope }: { slug: string; kind: ReportKind; scope: ReportScope }) {
  const path = `/t/${slug}/reports${TABS.find((t) => t.key === kind)!.path}`;
  const branchQ = scope.branchId ? `&branch=${scope.branchId}` : "";
  return (
    <Card>
      {scope.range.rejected && (
        <div className="px-5 pt-5">
          <Alert tone="warning">
            {scope.range.rejected === "too_long" ? "Reports can cover at most one year at a time." : "That date range is not valid (the start must be on or before the end)."} Showing {rangeText(scope)} instead.
          </Alert>
        </div>
      )}
      <CardContent className="flex flex-wrap items-end justify-between gap-4 pt-5">
        <div className="space-y-3">
          <nav aria-label="Date range" className="flex flex-wrap gap-2 text-sm">
            {(Object.keys(RANGE_PRESETS) as RangePreset[]).map((p) => (
              <Link key={p} href={`${path}?preset=${p}${branchQ}`} aria-current={scope.range.preset === p ? "true" : undefined}
                className={cn("rounded-full px-3 py-1", scope.range.preset === p ? "bg-primary text-white" : "bg-cream-100 text-brand-800 hover:bg-cream-200")}>
                {RANGE_PRESETS[p]}
              </Link>
            ))}
          </nav>
          <form action={path} className="flex flex-wrap items-end gap-2 text-sm">
            <label className="space-y-1"><span className="block text-xs text-ink-500">From</span>
              <input type="date" name="from" defaultValue={scope.range.from} max={scope.today} className="h-9 rounded-md border border-ink-200 bg-surface px-2" /></label>
            <label className="space-y-1"><span className="block text-xs text-ink-500">To</span>
              <input type="date" name="to" defaultValue={scope.range.to} max={scope.today} className="h-9 rounded-md border border-ink-200 bg-surface px-2" /></label>
            {scope.branches.length > 1 && (
              <label className="space-y-1"><span className="block text-xs text-ink-500">Branch</span>
                <select name="branch" defaultValue={scope.branchId ?? ""} className="h-9 rounded-md border border-ink-200 bg-surface px-2">
                  <option value="">All branches</option>
                  {scope.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select></label>
            )}
            <button type="submit" className={buttonVariants({ variant: "secondary", size: "sm" })}>Apply</button>
          </form>
        </div>
        <a href={`/t/${slug}/reports/export?${scopeQuery(scope, { kind })}`} className={buttonVariants({ variant: "ghost", size: "sm" })}>
          <Download />Download CSV
        </a>
      </CardContent>
    </Card>
  );
}

export function NotInPlan({ what }: { what: string }) {
  return (
    <Alert tone="info">
      {what} is part of Advanced analytics, which isn&apos;t included in your plan.
    </Alert>
  );
}

export function rangeText(scope: ReportScope): string {
  const f = (d: string) => new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));
  const b = scope.branchId ? scope.branches.find((x) => x.id === scope.branchId)?.name : scope.branches.length > 1 ? "All branches" : scope.branches[0]?.name;
  return `${scope.range.from === scope.range.to ? f(scope.range.from) : `${f(scope.range.from)} – ${f(scope.range.to)}`}${b ? ` · ${b}` : ""}`;
}
