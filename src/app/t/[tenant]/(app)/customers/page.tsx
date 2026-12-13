import { Suspense } from "react";
import Link from "next/link";
import { Search, UsersRound } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { StatCard } from "@/components/ui/stat-card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { requireStaff } from "@/lib/auth/tenant";
import { formatMoney } from "@/domain/money";
import { formatDateTime, requestTime } from "@/lib/utils";

const PAGE = 50;

export default function CustomersPage({ params, searchParams }: PageProps<"/t/[tenant]/customers">) {
  return (
    <div className="max-w-6xl space-y-6">
      <PageHeader title="Customers" description="Everyone who ordered with a mobile number: visits, spend, loyalty points and order history." />
      <Suspense fallback={<PageSkeleton />}><Customers params={params} searchParams={searchParams} /></Suspense>
    </div>
  );
}

type Row = {
  id: string; name: string | null; phone: string | null; total_orders: number; total_spent_minor: number;
  last_order_at: string | null; created_at: string;
  loyalty_accounts: { points_balance: number } | { points_balance: number }[] | null;
};

function pointsOf(la: Row["loyalty_accounts"]): number {
  if (!la) return 0;
  return Array.isArray(la) ? (la[0]?.points_balance ?? 0) : la.points_balance;
}

const SORTS = { recent: "last_order_at", visits: "total_orders", spent: "total_spent_minor", new: "created_at" } as const;

async function Customers({ params, searchParams }: Pick<PageProps<"/t/[tenant]/customers">, "params" | "searchParams">) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await requireStaff(slug, "customers.view");
  const raw = typeof sp.q === "string" ? sp.q.slice(0, 60) : "";
  const sort = (typeof sp.sort === "string" && sp.sort in SORTS ? sp.sort : "recent") as keyof typeof SORTS;
  const page = Math.max(0, Math.min(1000, Number(sp.page) || 0));

  // Only digits / letters / spaces reach the filter, so the PostgREST filter string can't be altered.
  const digits = raw.replace(/\D/g, "");
  const words = raw.replace(/[^\p{L}\p{N} ]/gu, "").trim();
  let query = ctx.db.from("customers")
    .select("id, name, phone, total_orders, total_spent_minor, last_order_at, created_at, loyalty_accounts ( points_balance )", { count: "exact" })
    .eq("tenant_id", ctx.tenant.id).is("deleted_at", null);
  if (digits.length >= 3 && digits.length === raw.replace(/[\s+()-]/g, "").length) {
    // A phone search: match the last digits so "98765 43210", "+91 98765…" and "43210" all work.
    query = query.like("phone", `%${digits.length > 10 ? digits.slice(-10) : digits}%`);
  } else if (words) {
    query = query.ilike("name", `%${words}%`);
  }
  const [{ data, error, count }, stats] = await Promise.all([
    query.order(SORTS[sort], { ascending: false, nullsFirst: false }).order("id").range(page * PAGE, page * PAGE + PAGE - 1).returns<Row[]>(),
    Promise.all([
      ctx.db.from("customers").select("id", { count: "exact", head: true }).eq("tenant_id", ctx.tenant.id).is("deleted_at", null),
      ctx.db.from("customers").select("id", { count: "exact", head: true }).eq("tenant_id", ctx.tenant.id).is("deleted_at", null).gte("total_orders", 2),
      ctx.db.from("customers").select("id", { count: "exact", head: true }).eq("tenant_id", ctx.tenant.id).is("deleted_at", null)
        .gte("last_order_at", new Date(requestTime() - 30 * 86400_000).toISOString()),
    ]),
  ]);
  if (error) return <Alert tone="danger">Customers could not be loaded.</Alert>;
  const rows = data ?? [];
  const [all, repeat, active] = stats.map((s) => s.count ?? 0);
  const href = (p: Record<string, string | number>) => {
    const u = new URLSearchParams({ ...(raw ? { q: raw } : {}), sort, ...Object.fromEntries(Object.entries(p).map(([k, v]) => [k, String(v)])) });
    return `/t/${slug}/customers?${u}`;
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="Customers" value={String(all)} />
        <StatCard label="Came back (2+ orders)" value={String(repeat)} hint={all ? `${Math.round((repeat / all) * 100)}% of customers` : undefined} />
        <StatCard label="Ordered in last 30 days" value={String(active)} />
      </div>

      <form className="flex flex-wrap items-end gap-2" action={`/t/${slug}/customers`}>
        <label className="min-w-64 flex-1">
          <span className="mb-1 block text-sm font-medium text-ink-700">Mobile number or name</span>
          <span className="relative block">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-400" aria-hidden />
            <input name="q" defaultValue={raw} inputMode="search" placeholder="98765 43210 or Priya"
              className="h-10 w-full rounded-md border border-ink-200 bg-surface pr-3 pl-9 text-sm focus:border-brand-500 focus:outline-none" />
          </span>
        </label>
        <label>
          <span className="mb-1 block text-sm font-medium text-ink-700">Sort</span>
          <select name="sort" defaultValue={sort} className="h-10 rounded-md border border-ink-200 bg-surface px-2 text-sm">
            <option value="recent">Last order</option><option value="visits">Most visits</option>
            <option value="spent">Most spent</option><option value="new">Newest</option>
          </select>
        </label>
        <Button type="submit">Search</Button>
        {raw && <Link href={`/t/${slug}/customers`} className="px-2 py-2 text-sm text-ink-500 hover:underline">Clear</Link>}
      </form>

      <Card>
        {rows.length === 0 ? (
          <EmptyState icon={UsersRound} title={raw ? "No customer found" : "No customers yet"}
            description={raw ? "Check the number. Customers appear here after their first order with a mobile number."
              : "Customers are added automatically when they order with a mobile number (QR or POS)."} />
        ) : (
          <Table>
            <THead><TR><TH>Customer</TH><TH className="text-right">Visits</TH><TH className="text-right">Spent</TH>
              <TH className="text-right">Points</TH><TH>Last order</TH></TR></THead>
            <TBody>
              {rows.map((c) => (
                <TR key={c.id}>
                  <TD>
                    <Link href={`/t/${slug}/customers/${c.id}`} className="font-medium text-ink-900 hover:underline">{c.name || "No name"}</Link>
                    <div className="text-xs text-ink-500">{c.phone ?? "—"}</div>
                  </TD>
                  <TD className="text-right tabular-nums">{c.total_orders}</TD>
                  <TD className="text-right tabular-nums">{formatMoney(c.total_spent_minor)}</TD>
                  <TD className="text-right tabular-nums">{pointsOf(c.loyalty_accounts)}</TD>
                  <TD className="text-ink-500">{c.last_order_at ? formatDateTime(c.last_order_at) : "—"}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {(count ?? 0) > PAGE && (
        <div className="flex items-center justify-between text-sm text-ink-500">
          <span>{page * PAGE + 1}–{Math.min((page + 1) * PAGE, count ?? 0)} of {count}</span>
          <span className="flex gap-2">
            {page > 0 && <Link className="hover:underline" href={href({ page: page - 1 })}>Previous</Link>}
            {(page + 1) * PAGE < (count ?? 0) && <Link className="hover:underline" href={href({ page: page + 1 })}>Next</Link>}
          </span>
        </div>
      )}
      <p className="text-xs text-ink-500">Visits and spend count completed, paid orders.</p>
    </div>
  );
}
