import { Suspense } from "react";
import { IndianRupee, ReceiptText, ShoppingBag, Users } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { StatCard } from "@/components/ui/stat-card";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { BarChart, RankBars } from "@/components/charts/bar-chart";
import { requireStaff } from "@/lib/auth/tenant";
import { reportScope, runReport, type SalesReport } from "@/lib/reports/server";
import { formatMoney } from "@/domain/money";
import { ORDER_TYPE_LABEL, PAYMENT_LABEL, SOURCE_LABEL, pct } from "@/domain/reports/reports";
import { ReportFilters, ReportsTabs, rangeText } from "./reports-ui";

export default function SalesReportPage(props: PageProps<"/t/[tenant]/reports">) {
  return <Suspense fallback={<PageSkeleton />}><Sales {...props} /></Suspense>;
}

async function Sales({ params, searchParams }: PageProps<"/t/[tenant]/reports">) {
  const [{ tenant: slug }, sp] = await Promise.all([params, searchParams]);
  const ctx = await requireStaff(slug, "reports.view");
  const scope = await reportScope(ctx, sp);
  const res = await runReport<SalesReport>(ctx, "sales", scope);
  const m = (v: number) => formatMoney(Number(v), scope.currency);
  const dayFmt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

  return (
    <div className="space-y-6">
      <PageHeader title="Reports" description={`Sales from your actual orders. ${rangeText(scope)}`} />
      <ReportsTabs slug={slug} active="sales" scope={scope} ctx={ctx} />
      <ReportFilters slug={slug} kind="sales" scope={scope} />
      {!res.ok ? <Alert tone="danger">{res.message}</Alert> : (() => {
        const r = res.data;
        const avg = r.orders ? Math.round(r.total_minor / r.orders) : 0;
        const days = r.by_day.map((d) => ({
          key: d.day, label: dayFmt.format(new Date(`${d.day}T00:00:00Z`)), value: Number(d.total_minor),
          display: m(d.total_minor), detail: `${d.orders} order${d.orders === 1 ? "" : "s"}`,
        }));
        const pay = Object.entries(r.by_payment).sort((a, b) => b[1].amount_minor - a[1].amount_minor);
        const payTotal = pay.reduce((s, [, v]) => s + Number(v.amount_minor), 0);
        return (
          <>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard label="Sales (incl. tax)" value={m(r.total_minor)} hint={`Net of tax ${m(r.net_minor)}`} icon={IndianRupee} />
              <StatCard label="Orders" value={r.orders} hint={r.cancelled ? `${r.cancelled} cancelled (${m(r.cancelled_minor)})` : "None cancelled"} icon={ReceiptText} />
              <StatCard label="Average bill" value={m(avg)} hint={`${r.items_sold} items sold`} icon={ShoppingBag} />
              <StatCard label="Customers" value={r.customers} hint="With a mobile number" icon={Users} />
            </div>
            {r.orders === 0 ? <Alert tone="info">No orders in this period.</Alert> : (
              <>
                {days.length > 1 && (
                  <Card>
                    <CardHeader><CardTitle>Sales by day</CardTitle><CardDescription>Hover or tab to a bar for the day&apos;s total.</CardDescription></CardHeader>
                    <CardContent><BarChart title="Sales by day" data={days} /></CardContent>
                  </Card>
                )}
                <div className="grid gap-6 lg:grid-cols-2">
                  <Card>
                    <CardHeader><CardTitle>Bill breakdown</CardTitle></CardHeader>
                    <CardContent>
                      <dl className="divide-y divide-ink-100 text-sm">
                        {[
                          ["Item value", r.subtotal_minor],
                          ["Discounts", -r.discount_minor, r.discount_minor ? `codes/offers ${m(r.coupon_minor)} · points ${m(r.points_minor)}` : ""],
                          ["Tax", r.tax_minor],
                          ["Charges & round-off", r.charges_minor],
                          ["Total", r.total_minor],
                          ["Not paid yet", r.unpaid_minor],
                        ].map(([k, v, note]) => (
                          <div key={k as string} className="flex justify-between gap-3 py-2">
                            <dt className="text-ink-600">{k}{note ? <span className="block text-xs text-ink-500">{note}</span> : null}</dt>
                            <dd className={k === "Total" ? "font-semibold tabular-nums" : "tabular-nums"}>{m(v as number)}</dd>
                          </div>
                        ))}
                      </dl>
                    </CardContent>
                  </Card>
                  <Card>
                    <CardHeader><CardTitle>Payments received</CardTitle><CardDescription>Captured payments for these orders</CardDescription></CardHeader>
                    <CardContent>
                      {pay.length === 0 ? <p className="text-sm text-ink-500">No payments recorded.</p> : (
                        <RankBars title="Payments by method" data={pay.map(([k, v]) => ({
                          key: k, label: PAYMENT_LABEL[k] ?? k, value: Number(v.amount_minor), display: m(v.amount_minor), detail: pct(Number(v.amount_minor), payTotal),
                        }))} />
                      )}
                    </CardContent>
                  </Card>
                  <Card>
                    <CardHeader><CardTitle>Where orders came from</CardTitle></CardHeader>
                    <CardContent>
                      <RankBars title="Orders by channel" data={Object.entries(r.by_source).map(([k, v]) => ({
                        key: k, label: SOURCE_LABEL[k] ?? k, value: Number(v.total_minor), display: m(v.total_minor), detail: `${v.orders} orders`,
                      }))} />
                    </CardContent>
                  </Card>
                  <Card>
                    <CardHeader><CardTitle>Order type</CardTitle></CardHeader>
                    <CardContent>
                      <RankBars title="Orders by type" data={Object.entries(r.by_type).map(([k, v]) => ({
                        key: k, label: ORDER_TYPE_LABEL[k] ?? k, value: Number(v.total_minor), display: m(v.total_minor), detail: `${v.orders} orders`,
                      }))} />
                    </CardContent>
                  </Card>
                </div>
                {r.by_branch.length > 1 && (
                  <Card>
                    <CardHeader><CardTitle>By branch</CardTitle></CardHeader>
                    <CardContent>
                      <Table>
                        <THead><TR><TH>Branch</TH><TH className="text-right">Orders</TH><TH className="text-right">Sales</TH><TH className="text-right">Share</TH></TR></THead>
                        <TBody>{r.by_branch.map((b) => (
                          <TR key={b.branch_id}><TD>{b.name}</TD><TD className="text-right tabular-nums">{b.orders}</TD>
                            <TD className="text-right tabular-nums">{m(b.total_minor)}</TD><TD className="text-right tabular-nums">{pct(b.total_minor, r.total_minor)}</TD></TR>
                        ))}</TBody>
                      </Table>
                    </CardContent>
                  </Card>
                )}
                <details className="rounded-lg border border-ink-100 bg-surface">
                  <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-ink-800">Daily table</summary>
                  <Table>
                    <THead><TR><TH>Day</TH><TH className="text-right">Orders</TH><TH className="text-right">Sales</TH></TR></THead>
                    <TBody>{r.by_day.map((d) => (
                      <TR key={d.day}><TD>{d.day}</TD><TD className="text-right tabular-nums">{d.orders}</TD><TD className="text-right tabular-nums">{m(d.total_minor)}</TD></TR>
                    ))}</TBody>
                  </Table>
                </details>
              </>
            )}
          </>
        );
      })()}
    </div>
  );
}
