import { Suspense } from "react";
import Link from "next/link";
import { Plus, Truck } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { requireStaff } from "@/lib/auth/tenant";
import { formatMoney } from "@/domain/money";
import { PO_STATUS_LABEL } from "@/domain/inventory/inventory";
import { poTone, PurchaseTabs } from "./purchase-tabs";

export default function PurchasesPage({ params, searchParams }: PageProps<"/t/[tenant]/purchases">) {
  return (
    <div className="max-w-6xl space-y-6">
      <PageHeader title="Purchasing" description="Order from suppliers, get approval, and receive deliveries straight into stock." />
      <Suspense fallback={<PageSkeleton />}><Orders params={params} searchParams={searchParams} /></Suspense>
    </div>
  );
}

type Po = { id: string; po_number: string; status: string; order_date: string; expected_date: string | null; total_minor: number;
  suppliers: { name: string } | null; branches: { name: string } | null };

async function Orders({ params, searchParams }: Pick<PageProps<"/t/[tenant]/purchases">, "params" | "searchParams">) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await requireStaff(slug, "purchases.view");
  const status = typeof sp.status === "string" && sp.status in PO_STATUS_LABEL ? sp.status : null;
  let q = ctx.db.from("purchase_orders").select("id, po_number, status, order_date, expected_date, total_minor, suppliers ( name ), branches ( name )")
    .eq("tenant_id", ctx.tenant.id).order("created_at", { ascending: false }).limit(200);
  if (status) q = q.eq("status", status);
  const { data, error } = await q.returns<Po[]>();
  if (error) return <Alert tone="danger">Purchase orders could not be loaded.</Alert>;
  const rows = data ?? [];
  const waiting = rows.filter((r) => r.status === "pending_approval").length;

  return (
    <div className="space-y-4">
      <PurchaseTabs slug={slug} active="orders" />
      <div className="flex flex-wrap items-center gap-2">
        {ctx.can("purchases.manage") && <Link href={`/t/${slug}/purchases/new`} className={buttonVariants()}><Plus />New purchase order</Link>}
        <span className="ml-auto flex flex-wrap gap-2 text-sm">
          <Link href={`/t/${slug}/purchases`} className={!status ? "font-medium text-brand-800" : "text-ink-500 hover:underline"}>All</Link>
          {["pending_approval", "approved", "partially_received", "received"].map((s) => (
            <Link key={s} href={`/t/${slug}/purchases?status=${s}`} className={status === s ? "font-medium text-brand-800" : "text-ink-500 hover:underline"}>{PO_STATUS_LABEL[s]}</Link>
          ))}
        </span>
      </div>
      {waiting > 0 && ctx.can("purchases.approve") && !status && (
        <Alert tone="warning">{waiting} purchase order{waiting > 1 ? "s are" : " is"} waiting for your approval.</Alert>
      )}
      <Card>
        {rows.length === 0 ? (
          <EmptyState icon={Truck} title="No purchase orders" description="Create one to order from a supplier, or use Receive goods for a quick market purchase." />
        ) : (
          <Table>
            <THead><TR><TH>PO</TH><TH>Supplier</TH><TH>Branch</TH><TH>Expected</TH><TH>Status</TH><TH className="text-right">Total</TH></TR></THead>
            <TBody>
              {rows.map((r) => (
                <TR key={r.id}>
                  <TD><Link href={`/t/${slug}/purchases/${r.id}`} className="font-medium text-ink-900 hover:underline">{r.po_number}</Link>
                    <div className="text-xs text-ink-500">{r.order_date}</div></TD>
                  <TD>{r.suppliers?.name}</TD>
                  <TD className="text-ink-500">{r.branches?.name}</TD>
                  <TD className="text-ink-500">{r.expected_date ?? "—"}</TD>
                  <TD><Badge tone={poTone(r.status)}>{PO_STATUS_LABEL[r.status]}</Badge></TD>
                  <TD className="text-right tabular-nums">{formatMoney(r.total_minor)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </div>
  );
}
