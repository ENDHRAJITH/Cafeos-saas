import { Suspense } from "react";
import type { Metadata } from "next";
import { AutoRefresh } from "@/components/auto-refresh";
import { requireFeature, requireStaff } from "@/lib/auth/tenant";
import { requestTime } from "@/lib/utils";
import { loadBranchScope } from "../(app)/tables/data";

export const metadata: Metadata = { title: "Order status display", robots: { index: false, follow: false } };

/**
 * Customer-facing "your order is ready" screen for a TV at the counter.
 * Opened on a signed-in staff device; shows order numbers only (no names,
 * items or amounts).
 */
export default function DisplayPage({ params, searchParams }: PageProps<"/t/[tenant]/display">) {
  return (
    <Suspense fallback={<main className="theme-fixed min-h-screen bg-ink-900" />}>
      <Display params={params} searchParams={searchParams} />
    </Suspense>
  );
}

const READY_SHOWN_MINUTES = 30;

async function Display({ params, searchParams }: Pick<PageProps<"/t/[tenant]/display">, "params" | "searchParams">) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await requireStaff(slug, "kitchen.view");
  requireFeature(ctx, slug, "kitchen_display");
  const { branch } = await loadBranchScope(ctx, sp.b);
  const now = requestTime();
  const { data } = branch
    ? await ctx.db.from("kitchen_tickets").select("order_id, order_number, status, ready_at")
      .eq("tenant_id", ctx.tenant.id).eq("branch_id", branch.id).in("status", ["confirmed", "accepted", "preparing", "ready"])
      .order("order_number").limit(200)
    : { data: [] };
  const rows = (data ?? []) as { order_id: string; order_number: number; status: string; ready_at: string | null }[];
  const preparing = rows.filter((r) => r.status !== "ready");
  const ready = rows.filter((r) => r.status === "ready" && (!r.ready_at || now - new Date(r.ready_at).getTime() < READY_SHOWN_MINUTES * 60_000))
    .sort((a, b) => (b.ready_at ?? "").localeCompare(a.ready_at ?? ""));

  return (
    <main className="theme-fixed grid min-h-screen grid-cols-2 bg-ink-900 text-white">
      <AutoRefresh active seconds={5} />
      <section aria-label="Preparing" className="border-r border-white/10 p-8">
        <h1 className="mb-6 text-3xl font-semibold text-white/70">Preparing</h1>
        <ul className="flex flex-wrap gap-4 text-5xl font-bold tabular-nums text-white/80">
          {preparing.map((r) => <li key={r.order_id}>{r.order_number}</li>)}
        </ul>
      </section>
      <section aria-label="Ready for pickup" className="bg-brand-800 p-8">
        <h2 className="mb-6 text-3xl font-semibold">Ready · please collect</h2>
        <ul className="flex flex-wrap gap-6 text-7xl font-bold tabular-nums">
          {ready.map((r) => <li key={r.order_id}>{r.order_number}</li>)}
        </ul>
      </section>
      <p className="col-span-2 bg-black/40 px-8 py-3 text-center text-lg text-white/70">{branch?.name ?? ctx.tenant.displayName}</p>
    </main>
  );
}
