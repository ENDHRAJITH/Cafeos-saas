import { Suspense } from "react";
import Link from "next/link";
import { ChefHat, Monitor } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ActionButton } from "@/components/action-button";
import { AutoRefresh } from "@/components/auto-refresh";
import { requireFeature, requireStaff } from "@/lib/auth/tenant";
import { cn, requestTime } from "@/lib/utils";
import { isKitchenStatus, itemsForStation, KITCHEN_NEXT, ticketAge, type KitchenStatus, type TicketItem } from "@/domain/kitchen/tickets";
import { loadBranchScope } from "../tables/data";
import { advanceTicket } from "./actions";
import { NewTicketChime } from "./chime";

export default function KitchenPage({ params, searchParams }: PageProps<"/t/[tenant]/kitchen">) {
  return <Suspense fallback={<PageSkeleton />}><Kitchen params={params} searchParams={searchParams} /></Suspense>;
}

type Ticket = {
  order_id: string; order_number: number; order_type: string; table_label: string | null; status: string; priority: boolean;
  station_ids: string[]; items: TicketItem[]; notes: string | null; confirmed_at: string | null; ready_at: string | null;
};

const COLUMNS: { key: string; title: string; statuses: KitchenStatus[] }[] = [
  { key: "new", title: "New", statuses: ["confirmed", "accepted"] },
  { key: "cooking", title: "Cooking", statuses: ["preparing"] },
  { key: "ready", title: "Ready", statuses: ["ready"] },
];

async function Kitchen({ params, searchParams }: Pick<PageProps<"/t/[tenant]/kitchen">, "params" | "searchParams">) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await requireStaff(slug, "kitchen.view");
  requireFeature(ctx, slug, "kitchen_display");
  const { branches, branch } = await loadBranchScope(ctx, sp.b);
  if (!branch) return <Card><EmptyState icon={ChefHat} title="No active branch" description="Kitchen tickets belong to a branch." /></Card>;

  const [{ data: stations }, { data }] = await Promise.all([
    ctx.db.from("kitchen_stations").select("id, name").eq("tenant_id", ctx.tenant.id).eq("branch_id", branch.id).eq("is_active", true).order("sort_order"),
    ctx.db.from("kitchen_tickets")
      .select("order_id, order_number, order_type, table_label, status, priority, station_ids, items, notes, confirmed_at, ready_at")
      .eq("tenant_id", ctx.tenant.id).eq("branch_id", branch.id).in("status", ["confirmed", "accepted", "preparing", "ready"])
      .order("priority", { ascending: false }).order("confirmed_at", { ascending: true }).limit(200).returns<Ticket[]>(),
  ]);
  const station = (stations ?? []).find((s) => s.id === sp.station) ?? null;
  const now = requestTime();
  const tickets = (data ?? [])
    .map((t) => ({ ...t, shown: itemsForStation(t.items ?? [], station?.id ?? null) }))
    .filter((t) => t.shown.length > 0);
  const link = (extra: Record<string, string | null>) => {
    const q = new URLSearchParams({ b: branch.id, ...(station ? { station: station.id } : {}) });
    for (const [k, v] of Object.entries(extra)) { if (v) q.set(k, v); else q.delete(k); }
    return `/t/${slug}/kitchen?${q}`;
  };

  return (
    <div className="space-y-4">
      <AutoRefresh active seconds={5} />
      <PageHeader title="Kitchen" description="Tickets for confirmed orders. Refreshes every 5 seconds. No prices are shown here."
        actions={
          <div className="flex items-center gap-2">
            <NewTicketChime ids={tickets.filter((t) => t.status === "confirmed").map((t) => t.order_id)} />
            <Link href={`/t/${slug}/display?b=${branch.id}`} target="_blank"
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-ink-100 bg-surface px-3 text-sm hover:bg-ink-50">
              <Monitor className="size-4" aria-hidden />Customer display
            </Link>
          </div>
        } />
      <div className="flex flex-wrap items-center gap-2">
        {branches.length > 1 && branches.map((b) => (
          <Link key={b.id} href={`/t/${slug}/kitchen?b=${b.id}`}
            className={cn("rounded-full px-3 py-1 text-sm", b.id === branch.id ? "bg-primary text-white" : "bg-cream-100 text-brand-800")}>{b.name}</Link>
        ))}
        {(stations ?? []).length > 0 && (
          <nav aria-label="Stations" className="flex flex-wrap gap-1 rounded-lg bg-ink-50 p-1 text-sm">
            <Link href={link({ station: null })} aria-current={!station ? "page" : undefined}
              className={cn("rounded-md px-3 py-1", !station ? "bg-surface font-medium shadow-sm" : "text-ink-500")}>All stations</Link>
            {(stations ?? []).map((s) => (
              <Link key={s.id} href={link({ station: s.id })} aria-current={station?.id === s.id ? "page" : undefined}
                className={cn("rounded-md px-3 py-1", station?.id === s.id ? "bg-surface font-medium shadow-sm" : "text-ink-500")}>{s.name}</Link>
            ))}
          </nav>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        {COLUMNS.map((col) => {
          const list = tickets.filter((t) => (col.statuses as string[]).includes(t.status));
          return (
            <section key={col.key} aria-label={col.title} className="space-y-3 rounded-card bg-ink-50/60 p-3">
              <h2 className="flex items-center justify-between font-semibold">{col.title}<span className="rounded-full bg-surface px-2 text-sm">{list.length}</span></h2>
              {list.length === 0 && <p className="py-6 text-center text-sm text-ink-500">Nothing here.</p>}
              {list.map((t) => {
                const age = ticketAge(t.status === "ready" ? t.ready_at : t.confirmed_at, now);
                const next = isKitchenStatus(t.status) ? KITCHEN_NEXT[t.status] : null;
                const allowed = next && ctx.can(next.to === "completed" ? "orders.update_status" : "kitchen.update");
                return (
                  <article key={t.order_id} aria-label={`Ticket ${t.order_number}`}
                    className={cn("rounded-lg border-2 bg-surface p-3 shadow-sm",
                      t.status === "ready" ? "border-brand-600" : age.level === "late" ? "border-danger-600" : age.level === "warn" ? "border-warning-600" : "border-transparent")}>
                    <header className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-xl font-bold">#{t.order_number}</p>
                        <p className="text-sm text-ink-700">{t.table_label ? `Table ${t.table_label}` : t.order_type === "takeaway" ? "Takeaway" : t.order_type === "dine_in" ? "Dine-in" : "Counter"}
                          {t.priority && <span className="ml-2 rounded bg-danger-solid px-1.5 text-xs font-semibold text-white">PRIORITY</span>}</p>
                      </div>
                      <span className={cn("rounded-md px-2 py-0.5 text-sm font-semibold tabular-nums",
                        t.status === "ready" ? "bg-brand-50 text-brand-800" : age.level === "late" ? "bg-danger-50 text-danger-700" : age.level === "warn" ? "bg-warning-50 text-warning-800" : "bg-ink-50 text-ink-700")}
                        title={t.status === "ready" ? "Minutes since ready" : "Minutes since the order was confirmed"}>
                        {age.minutes} min
                      </span>
                    </header>
                    <ul className="mt-2 space-y-1">
                      {t.shown.map((it) => (
                        <li key={it.id} className="text-base">
                          <span className="font-bold">{it.qty} ×</span> {it.name}{it.variant ? ` (${it.variant})` : ""}
                          {it.addons.length > 0 && <span className="block pl-6 text-sm text-ink-700">+ {it.addons.map((a) => a.name).join(", ")}</span>}
                          {it.notes && <span className="block pl-6 text-sm font-medium text-danger-700">“{it.notes}”</span>}
                        </li>
                      ))}
                    </ul>
                    {station && t.shown.length < (t.items ?? []).length && (
                      <p className="mt-1 text-xs text-ink-500">+ {(t.items ?? []).length - t.shown.length} item(s) at other stations</p>
                    )}
                    {t.notes && <p className="mt-2 rounded-md bg-cream-100 p-2 text-sm">Note: {t.notes}</p>}
                    {next && allowed && (
                      <div className="mt-3">
                        <ActionButton className="w-full" wrapperClassName="flex w-full" size="lg" variant={next.to === "ready" ? "primary" : "secondary"}
                          action={advanceTicket.bind(null, slug, t.order_id, t.status)}>{next.label}</ActionButton>
                      </div>
                    )}
                  </article>
                );
              })}
            </section>
          );
        })}
      </div>
    </div>
  );
}
