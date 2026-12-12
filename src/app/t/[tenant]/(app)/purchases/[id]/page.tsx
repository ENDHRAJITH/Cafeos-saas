import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PrintButton } from "../../tables/print/print-button";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { FormShell, TextField } from "@/components/form-kit";
import { LineEditor } from "@/components/inventory/line-editor";
import { requireStaff } from "@/lib/auth/tenant";
import { loadIngredientOptions, loadUnits, staffBranches } from "@/lib/inventory/server";
import { formatMoney } from "@/domain/money";
import { formatQty, PO_STATUS_LABEL, round4 } from "@/domain/inventory/inventory";
import { formatDateTime } from "@/lib/utils";
import { receiveGoods, savePurchaseOrder, setPoStatus } from "../actions";
import { PoForm } from "../po-form";
import { poTone } from "../purchase-tabs";

export default function PoPage({ params, searchParams }: PageProps<"/t/[tenant]/purchases/[id]">) {
  return (
    <div className="max-w-5xl space-y-6">
      <Suspense fallback={<PageSkeleton />}><Po params={params} searchParams={searchParams} /></Suspense>
    </div>
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Item = { id: string; ingredient_id: string; quantity: number; unit_id: string; unit_cost_minor: number; tax_rate_bps: number; received_quantity: number;
  ingredients: { name: string } | null; units: { code: string } | null };
type PoRow = { id: string; po_number: string; status: string; branch_id: string; supplier_id: string; order_date: string; expected_date: string | null;
  subtotal_minor: number; tax_minor: number; total_minor: number; notes: string | null; created_at: string; approved_at: string | null;
  suppliers: { name: string; phone: string | null } | null; branches: { name: string } | null; purchase_order_items: Item[] };

async function Po({ params, searchParams }: Pick<PageProps<"/t/[tenant]/purchases/[id]">, "params" | "searchParams">) {
  const { tenant: slug, id } = await params;
  const sp = await searchParams;
  if (!UUID.test(id)) notFound();
  const ctx = await requireStaff(slug, "purchases.view");
  const { data: po } = await ctx.db.from("purchase_orders")
    .select(`id, po_number, status, branch_id, supplier_id, order_date, expected_date, subtotal_minor, tax_minor, total_minor, notes, created_at, approved_at,
      suppliers ( name, phone ), branches ( name ),
      purchase_order_items ( id, ingredient_id, quantity, unit_id, unit_cost_minor, tax_rate_bps, received_quantity, ingredients ( name ), units ( code ) )`)
    .eq("tenant_id", ctx.tenant.id).eq("id", id).maybeSingle<PoRow>();
  if (!po) notFound();
  const { data: receipts } = await ctx.db.from("goods_receipts").select("id, receipt_number, received_at").eq("purchase_order_id", id).order("received_at");

  const canManage = ctx.can("purchases.manage");
  const editing = po.status === "draft" && canManage && sp.edit === "1";
  const receivable = (po.status === "approved" || po.status === "partially_received") && canManage;
  const items = po.purchase_order_items;
  const needsEditorData = editing || receivable;
  const [ingredients, units, branches, suppliers] = needsEditorData
    ? await Promise.all([loadIngredientOptions(ctx, po.branch_id), loadUnits(ctx), staffBranches(ctx),
        ctx.db.from("suppliers").select("id, name").eq("tenant_id", ctx.tenant.id).is("deleted_at", null).eq("is_active", true).order("name").then((r) => r.data ?? [])])
    : [[], [], [], []];

  const waText = encodeURIComponent([`Purchase order ${po.po_number}`, ...items.map((i) => `• ${i.ingredients?.name}: ${formatQty(Number(i.quantity), i.units?.code)}`),
    po.expected_date ? `Needed by ${po.expected_date}` : "", po.notes ?? ""].filter(Boolean).join("\n"));

  return (
    <>
      <Link href={`/t/${slug}/purchases`} className="inline-flex items-center gap-1 text-sm text-ink-500 hover:underline print:hidden"><ArrowLeft className="size-4" />Purchase orders</Link>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold text-ink-900">{po.po_number}</h1>
        <Badge tone={poTone(po.status)}>{PO_STATUS_LABEL[po.status]}</Badge>
        <span className="ml-auto flex gap-3 text-sm print:hidden">
          {po.suppliers?.phone && po.status !== "draft" && po.status !== "cancelled" && (
            <a className="text-brand-700 hover:underline" target="_blank" rel="noreferrer" href={`https://wa.me/${po.suppliers.phone.replace(/\D/g, "")}?text=${waText}`}>Send on WhatsApp</a>
          )}
        </span>
      </div>
      <p className="text-sm text-ink-500">{po.suppliers?.name} → {po.branches?.name} · ordered {po.order_date}{po.expected_date && ` · expected ${po.expected_date}`}
        {po.approved_at && ` · approved ${formatDateTime(po.approved_at)}`}</p>
      {sp.saved === "1" && <Alert tone="success">Purchase order saved as a draft.</Alert>}
      {typeof sp.received === "string" && <Alert tone="success">{sp.received.slice(0, 20)} received. Stock is updated.</Alert>}

      {editing ? (
        <Card><CardContent className="pt-5">
          <PoForm action={savePurchaseOrder.bind(null, slug, po.id)} branches={branches} suppliers={suppliers} ingredients={ingredients} units={units} submitLabel="Save draft"
            values={{ branchId: po.branch_id, supplierId: po.supplier_id, expectedDate: po.expected_date, notes: po.notes,
              lines: items.map((i) => ({ ingredientId: i.ingredient_id, qty: String(Number(i.quantity)), unitId: i.unit_id, cost: String(i.unit_cost_minor / 100), tax: i.tax_rate_bps ? String(i.tax_rate_bps / 100) : "" })) }} />
        </CardContent></Card>
      ) : (
        <Card>
          <Table>
            <THead><TR><TH>Item</TH><TH className="text-right">Ordered</TH><TH className="text-right">Received</TH><TH className="text-right">Price</TH><TH className="text-right">Tax</TH><TH className="text-right">Amount</TH></TR></THead>
            <TBody>
              {items.map((i) => (
                <TR key={i.id}>
                  <TD className="font-medium text-ink-900">{i.ingredients?.name}</TD>
                  <TD className="text-right tabular-nums">{formatQty(Number(i.quantity), i.units?.code)}</TD>
                  <TD className="text-right tabular-nums">{formatQty(Number(i.received_quantity), i.units?.code)}</TD>
                  <TD className="text-right tabular-nums">{formatMoney(i.unit_cost_minor)}/{i.units?.code}</TD>
                  <TD className="text-right tabular-nums">{i.tax_rate_bps ? `${i.tax_rate_bps / 100}%` : "—"}</TD>
                  <TD className="text-right tabular-nums">{formatMoney(Math.round(Number(i.quantity) * i.unit_cost_minor))}</TD>
                </TR>
              ))}
              <TR><TD colSpan={5} className="text-right text-ink-500">Subtotal</TD><TD className="text-right tabular-nums">{formatMoney(po.subtotal_minor)}</TD></TR>
              <TR><TD colSpan={5} className="text-right text-ink-500">Tax</TD><TD className="text-right tabular-nums">{formatMoney(po.tax_minor)}</TD></TR>
              <TR><TD colSpan={5} className="text-right font-semibold">Total</TD><TD className="text-right font-semibold tabular-nums">{formatMoney(po.total_minor)}</TD></TR>
            </TBody>
          </Table>
          {po.notes && <CardContent className="whitespace-pre-wrap pt-3 text-sm text-ink-700">{po.notes}</CardContent>}
        </Card>
      )}

      <div className="flex flex-wrap items-start gap-3 print:hidden">
        {po.status === "draft" && canManage && !editing && <Link href={`/t/${slug}/purchases/${po.id}?edit=1`} className="rounded-md px-3 py-2 text-sm text-brand-700 hover:bg-cream-100">Edit draft</Link>}
        {po.status === "draft" && canManage && (
          <FormShell inline action={setPoStatus.bind(null, slug, po.id, "submit")} submitLabel="Send for approval"><span /></FormShell>
        )}
        {(po.status === "draft" || po.status === "pending_approval") && ctx.can("purchases.approve") && (
          <FormShell inline action={setPoStatus.bind(null, slug, po.id, "approve")} submitLabel="Approve"><span /></FormShell>
        )}
        {(po.status === "partially_received" || po.status === "received") && canManage && (
          <FormShell inline action={setPoStatus.bind(null, slug, po.id, "close")} submitLabel="Close"><span /></FormShell>
        )}
        <PrintButton />
      </div>
      {po.status === "pending_approval" && !ctx.can("purchases.approve") && <Alert tone="info">Waiting for an owner or admin to approve.</Alert>}

      {receivable && (
        <Card className="print:hidden">
          <CardHeader><CardTitle>Receive delivery</CardTitle></CardHeader>
          <CardContent>
            <FormShell action={receiveGoods.bind(null, slug)} submitLabel="Add to stock">
              <input type="hidden" name="branchId" value={po.branch_id} />
              <input type="hidden" name="supplierId" value={po.supplier_id} />
              <input type="hidden" name="purchaseOrderId" value={po.id} />
              <LineEditor fixed ingredients={ingredients} units={units} columns={["qty", "unit", "cost", "batch", "expiry"]} qtyLabel="Received now"
                initial={items.filter((i) => Number(i.received_quantity) < Number(i.quantity)).map((i) => {
                  const left = round4(Number(i.quantity) - Number(i.received_quantity));
                  return { poItemId: i.id, ingredientId: i.ingredient_id, unitId: i.unit_id, qty: String(left), cost: String(i.unit_cost_minor / 100),
                    note: `${formatQty(left, i.units?.code)} still to come` };
                })} />
              <TextField name="notes" label="Note (invoice no., driver…)" maxLength={500} />
            </FormShell>
          </CardContent>
        </Card>
      )}

      {(po.status === "draft" || po.status === "pending_approval" || po.status === "approved") && canManage && (
        <details className="print:hidden">
          <summary className="cursor-pointer text-sm text-ink-500">Cancel this purchase order</summary>
          <div className="mt-2">
            <FormShell inline action={setPoStatus.bind(null, slug, po.id, "cancel")} submitLabel="Cancel order">
              <TextField name="reason" label="Reason" maxLength={200} placeholder="Supplier out of stock" />
            </FormShell>
          </div>
        </details>
      )}

      {(receipts ?? []).length > 0 && (
        <Card>
          <CardHeader><CardTitle>Deliveries</CardTitle></CardHeader>
          <CardContent className="space-y-1 text-sm">{(receipts ?? []).map((r) => <p key={r.id}>{r.receipt_number} · {formatDateTime(r.received_at)}</p>)}</CardContent>
        </Card>
      )}
    </>
  );
}
