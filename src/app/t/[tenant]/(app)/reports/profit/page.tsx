import { Suspense } from "react";
import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { StatCard } from "@/components/ui/stat-card";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { PageSkeleton } from "@/components/ui/skeleton";
import { RankBars } from "@/components/charts/bar-chart";
import { requireStaff } from "@/lib/auth/tenant";
import { reportScope, runReport, type ProfitReport } from "@/lib/reports/server";
import { formatMoney } from "@/domain/money";
import { pct } from "@/domain/reports/reports";
import { NotInPlan, ReportFilters, ReportsTabs, rangeText } from "../reports-ui";

export default function ProfitReportPage(props: PageProps<"/t/[tenant]/reports/profit">) {
  return <Suspense fallback={<PageSkeleton />}><Profit {...props} /></Suspense>;
}

async function Profit({ params, searchParams }: PageProps<"/t/[tenant]/reports/profit">) {
  const [{ tenant: slug }, sp] = await Promise.all([params, searchParams]);
  const ctx = await requireStaff(slug, "reports.financial");
  const scope = await reportScope(ctx, sp);
  const res = await runReport<ProfitReport>(ctx, "profit", scope);
  const m = (v: number) => formatMoney(Number(v), scope.currency);
  return (
    <div className="space-y-6">
      <PageHeader title="Reports" description={`Sales minus food cost, wastage and expenses. ${rangeText(scope)}`} />
      <ReportsTabs slug={slug} active="profit" scope={scope} ctx={ctx} />
      <ReportFilters slug={slug} kind="profit" scope={scope} />
      {!res.ok ? (res.notInPlan ? <NotInPlan what="The profit report" /> : <Alert tone="danger">{res.message}</Alert>) : (() => {
        const r = res.data;
        const gross = Number(r.net_sales_minor) - Number(r.food_cost_minor);
        const net = gross - Number(r.wastage_minor) - Number(r.expenses_minor);
        return (
          <>
            {r.uncosted_lines > 0 && (
              <Alert tone="warning">{r.uncosted_lines} stock deduction{r.uncosted_lines === 1 ? " has" : "s have"} no ingredient price yet, so food cost is understated.
                Receive goods with prices on the <Link className="underline" href={`/t/${slug}/purchases`}>Purchasing</Link> page.</Alert>
            )}
            {r.uncosted_wastage > 0 && (
              <Alert tone="warning">{r.uncosted_wastage} wastage entr{r.uncosted_wastage === 1 ? "y was" : "ies were"} recorded before the ingredient had a price, so wastage is understated.</Alert>
            )}
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard label="Net sales" value={m(r.net_sales_minor)} hint={`Excludes ${m(r.tax_minor)} tax`} />
              <StatCard label="Food cost" value={m(r.food_cost_minor)} hint={`${pct(Number(r.food_cost_minor), Number(r.net_sales_minor))} of sales, from recipes`} />
              <StatCard label="Gross profit" value={m(gross)} hint={pct(gross, Number(r.net_sales_minor))} />
              <StatCard label="Profit after expenses" value={m(net)} hint="Gross − wastage − expenses" />
            </div>
            <div className="grid gap-6 lg:grid-cols-2">
              <Card>
                <CardHeader><CardTitle>Profit and loss</CardTitle><CardDescription>Simple view; not an accounting statement</CardDescription></CardHeader>
                <CardContent>
                  <dl className="divide-y divide-ink-100 text-sm">
                    {([["Net sales", r.net_sales_minor, false], ["Food cost (recipes)", -r.food_cost_minor, false], ["Gross profit", gross, true],
                      ["Wastage", -r.wastage_minor, false], ["Expenses", -r.expenses_minor, false], ["Profit", net, true]] as [string, number, boolean][]).map(([k, v, bold]) => (
                      <div key={k} className="flex justify-between gap-3 py-2">
                        <dt className={bold ? "font-medium text-ink-900" : "text-ink-600"}>{k}</dt>
                        <dd className={bold ? "font-semibold tabular-nums" : "tabular-nums"}>{m(v)}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="mt-3 text-xs text-ink-500">Stock bought in this period: {m(r.purchases_minor)} (not subtracted: it is counted when used, through food cost).</p>
                </CardContent>
              </Card>
              <Card>
                <CardHeader><CardTitle>Expenses by category</CardTitle></CardHeader>
                <CardContent>
                  {r.expenses.length === 0 ? <p className="text-sm text-ink-500">No expenses recorded. Add them on the <Link className="underline" href={`/t/${slug}/expenses`}>Expenses</Link> page.</p> : (
                    <RankBars title="Expenses by category" data={r.expenses.map((e) => ({
                      key: e.category, label: e.category, value: Number(e.amount_minor), display: m(e.amount_minor), detail: pct(Number(e.amount_minor), Number(r.expenses_minor)),
                    }))} />
                  )}
                </CardContent>
              </Card>
            </div>
          </>
        );
      })()}
    </div>
  );
}
