import { Suspense } from "react";
import { PageHeader } from "@/components/ui/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { BarChart } from "@/components/charts/bar-chart";
import { Heatmap } from "@/components/charts/heatmap";
import { requireStaff } from "@/lib/auth/tenant";
import { reportScope, runReport, type HoursReport } from "@/lib/reports/server";
import { formatMoney } from "@/domain/money";
import { DAY_NAMES, hourLabel } from "@/domain/reports/reports";
import { NotInPlan, ReportFilters, ReportsTabs, rangeText } from "../reports-ui";

export default function HoursReportPage(props: PageProps<"/t/[tenant]/reports/hours">) {
  return <Suspense fallback={<PageSkeleton />}><Hours {...props} /></Suspense>;
}

// Monday first, the way a cafe week reads.
const ROW_ORDER = [1, 2, 3, 4, 5, 6, 0];

async function Hours({ params, searchParams }: PageProps<"/t/[tenant]/reports/hours">) {
  const [{ tenant: slug }, sp] = await Promise.all([params, searchParams]);
  const ctx = await requireStaff(slug, "reports.view");
  const scope = await reportScope(ctx, sp);
  const res = await runReport<HoursReport>(ctx, "hours", scope);
  const m = (v: number) => formatMoney(Number(v), scope.currency);
  return (
    <div className="space-y-6">
      <PageHeader title="Reports" description={`When customers order, in your local time. ${rangeText(scope)}`} />
      <ReportsTabs slug={slug} active="hours" scope={scope} ctx={ctx} />
      <ReportFilters slug={slug} kind="hours" scope={scope} />
      {!res.ok ? (res.notInPlan ? <NotInPlan what="Peak hours" /> : <Alert tone="danger">{res.message}</Alert>)
        : res.data.by_hour.length === 0 ? <Alert tone="info">No orders in this period.</Alert> : (() => {
          const r = res.data;
          const hours = r.by_hour.map((h) => h.hour);
          const first = Math.min(...hours), last = Math.max(...hours);
          const span = Array.from({ length: last - first + 1 }, (_, i) => first + i);
          const byHour = new Map(r.by_hour.map((h) => [h.hour, h]));
          const peak = [...r.by_hour].sort((a, b) => b.orders - a.orders)[0];
          const busiestDay = [...r.by_dow].sort((a, b) => b.orders - a.orders)[0];
          return (
            <>
              <Alert tone="info">Busiest hour: <strong>{hourLabel(peak.hour)}–{hourLabel((peak.hour + 1) % 24)}</strong> ({peak.orders} orders). Busiest day: <strong>{DAY_NAMES[busiestDay.dow]}</strong> ({busiestDay.orders} orders).</Alert>
              <Card>
                <CardHeader><CardTitle>Orders by hour</CardTitle></CardHeader>
                <CardContent><BarChart title="Orders by hour of day" labelEvery={span.length > 12 ? 2 : 1} data={span.map((h) => {
                  const v = byHour.get(h);
                  return { key: String(h), label: hourLabel(h), value: v?.orders ?? 0, display: `${v?.orders ?? 0} orders`, detail: m(v?.total_minor ?? 0) };
                })} /></CardContent>
              </Card>
              <Card>
                <CardHeader><CardTitle>Day × hour</CardTitle><CardDescription>Darker = more orders. Plan staff and prep around the dark cells.</CardDescription></CardHeader>
                <CardContent>
                  <Heatmap title="Orders by weekday and hour" rows={ROW_ORDER.map((d) => DAY_NAMES[d])}
                    cols={span.map((h, i) => ({ key: h, label: hourLabel(h), show: i % 2 === 0 }))}
                    cells={r.cells.map((c) => ({ row: ROW_ORDER.indexOf(c.dow), col: c.hour, value: c.orders, display: `${c.orders} orders · ${m(c.total_minor)}` }))} />
                </CardContent>
              </Card>
              <details className="rounded-lg border border-ink-100 bg-surface">
                <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-ink-800">Table</summary>
                <Table>
                  <THead><TR><TH>Hour</TH><TH className="text-right">Orders</TH><TH className="text-right">Sales</TH></TR></THead>
                  <TBody>{r.by_hour.map((h) => (
                    <TR key={h.hour}><TD>{hourLabel(h.hour)}</TD><TD className="text-right tabular-nums">{h.orders}</TD><TD className="text-right tabular-nums">{m(h.total_minor)}</TD></TR>
                  ))}</TBody>
                </Table>
              </details>
            </>
          );
        })()}
    </div>
  );
}
