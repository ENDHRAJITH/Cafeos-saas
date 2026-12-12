import { Suspense } from "react";
import Link from "next/link";
import { Store } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { CheckboxField, FormShell, TextField, TextareaField } from "@/components/form-kit";
import { requireStaff } from "@/lib/auth/tenant";
import { formatMoney } from "@/domain/money";
import { PurchaseTabs } from "../purchase-tabs";
import { saveSupplier } from "../actions";

export default function SuppliersPage({ params, searchParams }: PageProps<"/t/[tenant]/purchases/suppliers">) {
  return (
    <div className="max-w-6xl space-y-6">
      <PageHeader title="Purchasing" description="Who you buy from, their contact details and payment terms." />
      <Suspense fallback={<PageSkeleton />}><Suppliers params={params} searchParams={searchParams} /></Suspense>
    </div>
  );
}

type Row = { id: string; name: string; contact_name: string | null; phone: string | null; email: string | null; tax_registration_no: string | null;
  address: string | null; payment_terms_days: number; notes: string | null; is_active: boolean };

async function Suppliers({ params, searchParams }: Pick<PageProps<"/t/[tenant]/purchases/suppliers">, "params" | "searchParams">) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await requireStaff(slug, "suppliers.view");
  const [{ data, error }, { data: bal }, { data: spend }] = await Promise.all([
    ctx.db.from("suppliers").select("id, name, contact_name, phone, email, tax_registration_no, address, payment_terms_days, notes, is_active")
      .eq("tenant_id", ctx.tenant.id).is("deleted_at", null).order("name").returns<Row[]>(),
    ctx.db.from("supplier_balances").select("supplier_id, outstanding_minor").eq("tenant_id", ctx.tenant.id),
    ctx.can("purchases.view")
      ? ctx.db.from("purchase_orders").select("supplier_id, total_minor, status").eq("tenant_id", ctx.tenant.id).in("status", ["received", "partially_received", "closed"])
      : Promise.resolve({ data: [] as { supplier_id: string; total_minor: number }[] }),
  ]);
  if (error) return <Alert tone="danger">Suppliers could not be loaded.</Alert>;
  const rows = data ?? [];
  const owed = new Map((bal ?? []).map((b) => [b.supplier_id, Number(b.outstanding_minor)]));
  const bought = new Map<string, number>();
  for (const p of spend ?? []) bought.set(p.supplier_id, (bought.get(p.supplier_id) ?? 0) + p.total_minor);
  const can = ctx.can("suppliers.manage");
  const editing = typeof sp.edit === "string" ? rows.find((r) => r.id === sp.edit) ?? null : null;

  return (
    <div className="space-y-4">
      <PurchaseTabs slug={slug} active="suppliers" />
      {can && (
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>{editing ? `Edit ${editing.name}` : "Add a supplier"}</CardTitle>
            {editing && <Link href={`/t/${slug}/purchases/suppliers`} className="text-sm text-brand-700 hover:underline">Cancel</Link>}
          </CardHeader>
          <CardContent>
            <FormShell key={editing?.id ?? "new"} action={saveSupplier.bind(null, slug, editing?.id ?? null)} submitLabel={editing ? "Save" : "Add supplier"} className="grid gap-4 sm:grid-cols-3">
              <TextField name="name" label="Business name" defaultValue={editing?.name} maxLength={120} placeholder="Fresh Farms Dairy" />
              <TextField name="contactName" label="Contact person" defaultValue={editing?.contact_name} maxLength={80} />
              <TextField name="phone" label="Mobile" defaultValue={editing?.phone} inputMode="tel" placeholder="98765 43210" />
              <TextField name="email" label="Email" defaultValue={editing?.email} inputMode="email" />
              <TextField name="taxNo" label="GSTIN (optional)" defaultValue={editing?.tax_registration_no} maxLength={30} />
              <TextField name="paymentTermsDays" label="Pays within (days)" defaultValue={editing?.payment_terms_days ?? 0} inputMode="numeric" />
              <TextareaField name="address" label="Address" defaultValue={editing?.address} rows={2} className="sm:col-span-2" />
              <CheckboxField name="isActive" label="Active" defaultChecked={editing?.is_active ?? true} className="self-end pb-2" />
              <TextareaField name="notes" label="Notes" defaultValue={editing?.notes} rows={2} className="sm:col-span-3" />
            </FormShell>
          </CardContent>
        </Card>
      )}
      <Card>
        {rows.length === 0 ? <EmptyState icon={Store} title="No suppliers yet" description="Add the people you buy milk, vegetables, beans and packaging from." /> : (
          <Table>
            <THead><TR><TH>Supplier</TH><TH>Contact</TH><TH>Terms</TH><TH className="text-right">Bought</TH><TH className="text-right">Owed</TH>{can && <TH />}</TR></THead>
            <TBody>
              {rows.map((r) => (
                <TR key={r.id}>
                  <TD><span className="font-medium text-ink-900">{r.name}</span> {!r.is_active && <Badge>Inactive</Badge>}
                    {r.tax_registration_no && <div className="text-xs text-ink-500">GSTIN {r.tax_registration_no}</div>}</TD>
                  <TD className="text-ink-700">{[r.contact_name, r.phone].filter(Boolean).join(" · ") || "—"}
                    {r.phone && <a className="ml-2 text-xs text-brand-700 hover:underline" href={`https://wa.me/${r.phone.replace(/\D/g, "")}`} target="_blank" rel="noreferrer">WhatsApp</a>}</TD>
                  <TD className="text-ink-500">{r.payment_terms_days ? `${r.payment_terms_days} days` : "On delivery"}</TD>
                  <TD className="text-right tabular-nums">{formatMoney(bought.get(r.id) ?? 0)}</TD>
                  <TD className="text-right tabular-nums">{owed.get(r.id) ? formatMoney(owed.get(r.id)!) : "—"}</TD>
                  {can && <TD className="text-right"><Link className="text-sm text-brand-700 hover:underline" href={`/t/${slug}/purchases/suppliers?edit=${r.id}`}>Edit</Link></TD>}
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </div>
  );
}
