import { Suspense } from "react";
import { PageHeader } from "@/components/ui/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { RankBars } from "@/components/charts/bar-chart";
import { requireStaff } from "@/lib/auth/tenant";
import { reportScope, runReport, type ItemsReport } from "@/lib/reports/server";
import { formatMoney } from "@/domain/money";
import { pct } from "@/domain/reports/reports";
import { NotInPlan, ReportFilters, ReportsTabs, rangeText } from "../reports-ui";

export default function ItemsReportPage(props: PageProps<"/t/[tenant]/reports/items">) {
  return <Suspense fallback={<PageSkeleton />}><Items {...props} /></Suspense>;
}

async function Items({ params, searchParams }: PageProps<"/t/[tenant]/reports/items">) {
  const [{ tenant: slug }, sp] = await Promise.all([params, searchParams]);
  const ctx = await requireStaff(slug, "reports.view");
  const scope = await reportScope(ctx, sp);
  const res = await runReport<ItemsReport>(ctx, "items", scope);
  const m = (v: number) => formatMoney(Number(v), scope.currency);
  return (
    <div className="space-y-6">
      <PageHeader title="Reports" description={`What sells: quantity and revenue per menu item. ${rangeText(scope)}`} />
      <ReportsTabs slug={slug} active="items" scope={scope} ctx={ctx} />
      <ReportFilters slug={slug} kind="items" scope={scope} />
      {!res.ok ? (res.notInPlan ? <NotInPlan what="The items report" /> : <Alert tone="danger">{res.message}</Alert>)
        : res.data.items.length === 0 ? <Alert tone="info">No items sold in this period.</Alert> : (() => {
          const r = res.data;
          const top = r.items.slice(0, 10);
          const bottom = r.items.length > 10 ? [...r.items].sort((a, b) => a.qty - b.qty).slice(0, 5) : [];
          return (
            <>
              <div className="grid gap-6 lg:grid-cols-2">
                <Card>
                  <CardHeader><CardTitle>Top sellers</CardTitle><CardDescription>By revenue (incl. tax)</CardDescription></CardHeader>
                  <CardContent><RankBars title="Top items by revenue" data={top.map((i) => ({
                    key: i.product_id, label: i.name, value: Number(i.revenue_minor), display: m(i.revenue_minor), detail: `${i.qty} sold`,
                  }))} /></CardContent>
                </Card>
                <Card>
                  <CardHeader><CardTitle>Categories</CardTitle></CardHeader>
                  <CardContent><RankBars title="Revenue by category" data={r.categories.map((c) => ({
                    key: c.name, label: c.name, value: Number(c.revenue_minor), display: m(c.revenue_minor), detail: pct(Number(c.revenue_minor), Number(r.revenue_minor)),
                  }))} /></CardContent>
                </Card>
              </div>
              {bottom.length > 0 && (
                <Card>
                  <CardHeader><CardTitle>Slow movers</CardTitle><CardDescription>Fewest sold: worth a look when you update the menu</CardDescription></CardHeader>
                  <CardContent className="flex flex-wrap gap-2 text-sm">
                    {bottom.map((i) => <span key={i.product_id} className="rounded-full bg-cream-100 px-3 py-1 text-brand-800">{i.name} · {i.qty}</span>)}
                  </CardContent>
                </Card>
              )}
              <Card>
                <CardHeader><CardTitle>All items</CardTitle></CardHeader>
                <CardContent>
                  <Table>
                    <THead><TR><TH>Item</TH><TH>Category</TH><TH className="text-right">Sold</TH><TH className="text-right">Revenue</TH><TH className="text-right">Share</TH></TR></THead>
                    <TBody>{r.items.map((i) => (
                      <TR key={i.product_id}><TD className="font-medium">{i.name}</TD><TD className="text-ink-500">{i.category ?? "—"}</TD>
                        <TD className="text-right tabular-nums">{i.qty}</TD><TD className="text-right tabular-nums">{m(i.revenue_minor)}</TD>
                        <TD className="text-right tabular-nums">{(i.share_bps / 100).toFixed(1)}%</TD></TR>
                    ))}</TBody>
                  </Table>
                </CardContent>
              </Card>
              {r.variants.length > 0 && (
                <Card>
                  <CardHeader><CardTitle>Sizes / variants</CardTitle></CardHeader>
                  <CardContent>
                    <Table>
                      <THead><TR><TH>Item</TH><TH>Size</TH><TH className="text-right">Sold</TH><TH className="text-right">Revenue</TH></TR></THead>
                      <TBody>{r.variants.map((v) => (
                        <TR key={`${v.name}-${v.variant}`}><TD>{v.name}</TD><TD>{v.variant}</TD><TD className="text-right tabular-nums">{v.qty}</TD><TD className="text-right tabular-nums">{m(v.revenue_minor)}</TD></TR>
                      ))}</TBody>
                    </Table>
                  </CardContent>
                </Card>
              )}
            </>
          );
        })()}
    </div>
  );
}
