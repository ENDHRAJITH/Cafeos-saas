import { Suspense } from "react";
import Link from "next/link";
import { CalendarCheck } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { EmptyState } from "@/components/ui/empty-state";
import { FormShell, TextareaField, TextField } from "@/components/form-kit";
import { requireStaff } from "@/lib/auth/tenant";
import { formatMoney } from "@/domain/money";
import { cn, requestTime } from "@/lib/utils";
import { loadBranchScope } from "../tables/data";
import { closeDay } from "./actions";

export default function DayClosePage({ params, searchParams }: PageProps<"/t/[tenant]/day-close">) {
  return (
    <div className="max-w-4xl space-y-6">
      <PageHeader title="Day close" description="Count the cash drawer at the end of the day. Sales and payment totals come from recorded bills." />
      <Suspense fallback={<PageSkeleton />}><DayClose params={params} searchParams={searchParams} /></Suspense>
    </div>
  );
}

type Summary = {
  orders_count: number; cancelled_count: number; open_orders_count: number; gross_sales_minor: number; tax_minor: number;
  unpaid_minor: number; payments: Record<string, number>;
};
type Closing = Summary & {
  id: string; business_date: string; opening_float_minor: number; expected_cash_minor: number; counted_cash_minor: number;
  difference_minor: number; notes: string | null; closed_at: string;
};
const METHOD_LABEL: Record<string, string> = { cash: "Cash", upi: "UPI", card: "Card", netbanking: "Net banking", wallet: "Wallet", manual: "Manual", other: "Other" };

async function DayClose({ params, searchParams }: Pick<PageProps<"/t/[tenant]/day-close">, "params" | "searchParams">) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await requireStaff(slug, "pos.close_day");
  const { branches, branch } = await loadBranchScope(ctx, sp.b);
  if (!branch) return <Card><EmptyState icon={CalendarCheck} title="No active branch" /></Card>;
  const { data: b } = await ctx.db.from("branches").select("timezone").eq("id", branch.id).maybeSingle();
  const tz = b?.timezone ?? "Asia/Kolkata";
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(requestTime()));
  const date = typeof sp.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) && sp.date <= today ? sp.date : today;

  const [{ data: closing }, { data: recent }, preview] = await Promise.all([
    ctx.db.from("day_closings").select("*").eq("tenant_id", ctx.tenant.id).eq("branch_id", branch.id).eq("business_date", date).maybeSingle<Closing>(),
    ctx.db.from("day_closings").select("id, business_date, gross_sales_minor, expected_cash_minor, counted_cash_minor, difference_minor")
      .eq("tenant_id", ctx.tenant.id).eq("branch_id", branch.id).order("business_date", { ascending: false }).limit(14),
    ctx.db.rpc("preview_business_day", { p_branch: branch.id, p_date: date }),
  ]);
  const s = (closing ?? preview.data) as Summary | null;
  const money = (m: number) => formatMoney(m);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {branches.length > 1 && branches.map((x) => (
          <Link key={x.id} href={`/t/${slug}/day-close?b=${x.id}`}
            className={cn("rounded-full px-3 py-1 text-sm", x.id === branch.id ? "bg-primary text-white" : "bg-cream-100 text-brand-800")}>{x.name}</Link>
        ))}
        <form className="ml-auto flex items-center gap-2 text-sm" action={`/t/${slug}/day-close`}>
          <input type="hidden" name="b" value={branch.id} />
          <label htmlFor="date" className="text-ink-500">Business day</label>
          <input id="date" type="date" name="date" defaultValue={date} max={today} className="h-9 rounded-md border border-ink-100 px-2" />
          <button className="h-9 rounded-md border border-ink-100 bg-surface px-3">Show</button>
        </form>
      </div>

      {!s ? <Alert tone="danger">The day&apos;s totals could not be loaded.</Alert> : (
        <Card>
          <CardHeader><CardTitle>{branch.name} · {date}{closing ? " · closed" : ""}</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Stat label="Bills" value={String(s.orders_count)} />
              <Stat label="Sales" value={money(s.gross_sales_minor)} />
              <Stat label="Tax in sales" value={money(s.tax_minor)} />
              <Stat label="Cancelled" value={String(s.cancelled_count)} />
            </dl>
            <div>
              <h3 className="mb-1 text-sm font-semibold">Payments received</h3>
              {Object.keys(s.payments ?? {}).length === 0 ? <p className="text-sm text-ink-500">No payments recorded.</p> : (
                <dl className="grid grid-cols-2 gap-x-6 text-sm sm:grid-cols-4">
                  {Object.entries(s.payments).map(([m, amt]) => (
                    <div key={m} className="flex justify-between border-b border-ink-100 py-1"><dt className="text-ink-500">{METHOD_LABEL[m] ?? m}</dt><dd>{money(Number(amt))}</dd></div>
                  ))}
                </dl>
              )}
            </div>
            {s.unpaid_minor > 0 && <Alert tone="warning">{money(s.unpaid_minor)} of this day&apos;s bills is not paid yet.</Alert>}
            {s.open_orders_count > 0 && !closing && (
              <Alert tone="warning">{s.open_orders_count} order(s) are still open. You can close anyway; they stay on the Orders board.</Alert>
            )}

            {closing ? (
              <dl className="grid grid-cols-2 gap-3 rounded-lg bg-cream-100 p-3 sm:grid-cols-4">
                <Stat label="Opening float" value={money(closing.opening_float_minor)} />
                <Stat label="Expected cash" value={money(closing.expected_cash_minor)} />
                <Stat label="Counted cash" value={money(closing.counted_cash_minor)} />
                <Stat label={closing.difference_minor < 0 ? "Short" : closing.difference_minor > 0 ? "Over" : "Difference"}
                  value={money(Math.abs(closing.difference_minor))} tone={closing.difference_minor === 0 ? undefined : "danger"} />
                {closing.notes && <p className="col-span-full text-sm">Note: {closing.notes}</p>}
              </dl>
            ) : (
              <FormShell action={closeDay.bind(null, slug, branch.id, date)} submitLabel="Close the day" className="grid gap-4 sm:grid-cols-2">
                <TextField name="openingFloat" label="Opening float (cash in drawer at start)" inputMode="decimal" placeholder="0" />
                <TextField name="countedCash" label="Cash counted now" inputMode="decimal" placeholder="0.00"
                  hint={`Cash takings today: ${money(Number(s.payments?.cash ?? 0))}`} />
                <TextareaField name="notes" label="Note (optional)" className="sm:col-span-2" rows={2} />
                <p className="text-xs text-ink-500 sm:col-span-2">A closed day can&apos;t be edited. The close is recorded in the audit log.</p>
              </FormShell>
            )}
          </CardContent>
        </Card>
      )}

      {(recent ?? []).length > 0 && (
        <Card>
          <CardHeader><CardTitle>Recent closes</CardTitle></CardHeader>
          <CardContent>
            <table className="w-full text-sm">
              <thead><tr className="text-left text-ink-500"><th className="py-1 font-normal">Day</th><th className="font-normal">Sales</th><th className="font-normal">Expected cash</th><th className="font-normal">Counted</th><th className="font-normal">Difference</th></tr></thead>
              <tbody>
                {(recent ?? []).map((r) => (
                  <tr key={r.id} className="border-t border-ink-100">
                    <td className="py-1"><Link className="text-brand-700 hover:underline" href={`/t/${slug}/day-close?b=${branch.id}&date=${r.business_date}`}>{r.business_date}</Link></td>
                    <td>{money(r.gross_sales_minor)}</td><td>{money(r.expected_cash_minor)}</td><td>{money(r.counted_cash_minor)}</td>
                    <td className={r.difference_minor === 0 ? "" : "text-danger-700"}>{r.difference_minor > 0 ? "+" : ""}{money(r.difference_minor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "danger" }) {
  return (
    <div>
      <dt className="text-xs text-ink-500">{label}</dt>
      <dd className={cn("text-lg font-semibold", tone === "danger" && "text-danger-700")}>{value}</dd>
    </div>
  );
}
