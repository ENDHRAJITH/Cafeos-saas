import { Suspense } from "react";
import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { requireStaff } from "@/lib/auth/tenant";
import { pickBranch, staffBranches } from "@/lib/inventory/server";
import { formatDateTime } from "@/lib/utils";
import { formatQty, MOVEMENT_LABEL } from "@/domain/inventory/inventory";
import { BranchPicker, InventoryTabs } from "../inventory-tabs";

export default function HistoryPage({ params, searchParams }: PageProps<"/t/[tenant]/inventory/history">) {
  return (
    <div className="max-w-6xl space-y-6">
      <PageHeader title="Inventory" description="Every stock change: sales, deliveries, counts and wastage. Entries are never edited." />
      <Suspense fallback={<PageSkeleton />}><History params={params} searchParams={searchParams} /></Suspense>
    </div>
  );
}

type Move = {
  id: string; movement_type: string; quantity: number; reason: string | null; created_at: string; ingredient_id: string;
  ingredients: { name: string; units: { code: string } | null } | null;
};
const UUID = /^[0-9a-f-]{36}$/i;

async function History({ params, searchParams }: Pick<PageProps<"/t/[tenant]/inventory/history">, "params" | "searchParams">) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await requireStaff(slug, "inventory.view");
  const branches = await staffBranches(ctx);
  const branch = pickBranch(branches, sp.branch);
  if (!branch) return <Alert tone="warning">You don&apos;t have access to any branch.</Alert>;
  const ingredient = typeof sp.ingredient === "string" && UUID.test(sp.ingredient) ? sp.ingredient : null;
  let q = ctx.db.from("stock_movements").select("id, movement_type, quantity, reason, created_at, ingredient_id, ingredients ( name, units ( code ) )")
    .eq("tenant_id", ctx.tenant.id).eq("branch_id", branch.id).order("created_at", { ascending: false }).limit(300);
  if (ingredient) q = q.eq("ingredient_id", ingredient);
  const { data, error } = await q.returns<Move[]>();
  if (error) return <Alert tone="danger">History could not be loaded.</Alert>;
  const rows = data ?? [];
  const name = ingredient ? rows[0]?.ingredients?.name : null;

  return (
    <div className="space-y-4">
      <InventoryTabs slug={slug} active="history" branch={branch.id} />
      <BranchPicker base={`/t/${slug}/inventory/history`} branches={branches} current={branch.id} extra={ingredient ? { ingredient } : {}} />
      {ingredient && (
        <p className="text-sm text-ink-700">Showing <b>{name ?? "this ingredient"}</b> · <Link className="text-brand-700 hover:underline" href={`/t/${slug}/inventory/history?branch=${branch.id}`}>show all</Link></p>
      )}
      <Card>
        {rows.length === 0 ? <p className="p-6 text-sm text-ink-500">No stock changes yet.</p> : (
          <Table>
            <THead><TR><TH>When</TH><TH>Ingredient</TH><TH>What</TH><TH className="text-right">Change</TH></TR></THead>
            <TBody>
              {rows.map((m) => (
                <TR key={m.id}>
                  <TD className="text-ink-500">{formatDateTime(m.created_at)}</TD>
                  <TD><Link className="hover:underline" href={`/t/${slug}/inventory/history?branch=${branch.id}&ingredient=${m.ingredient_id}`}>{m.ingredients?.name}</Link></TD>
                  <TD>{MOVEMENT_LABEL[m.movement_type] ?? m.movement_type}{m.reason && <span className="text-ink-500"> · {m.reason}</span>}</TD>
                  <TD className={`text-right tabular-nums ${Number(m.quantity) > 0 ? "text-emerald-700" : "text-danger-700"}`}>
                    {Number(m.quantity) > 0 ? "+" : ""}{formatQty(Number(m.quantity), m.ingredients?.units?.code)}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {rows.length === 300 && <p className="text-xs text-ink-500">Showing the latest 300 changes.</p>}
    </div>
  );
}
