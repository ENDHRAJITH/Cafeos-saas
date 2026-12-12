import { Suspense } from "react";
import Link from "next/link";
import { Receipt } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { EmptyState } from "@/components/ui/empty-state";
import { StatCard } from "@/components/ui/stat-card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ActionButton } from "@/components/action-button";
import { FormShell, SelectField, TextField } from "@/components/form-kit";
import { requireStaff } from "@/lib/auth/tenant";
import { staffBranches } from "@/lib/inventory/server";
import { formatMoney } from "@/domain/money";
import { requestTime, zonedDate } from "@/lib/utils";
import { EXPENSE_METHODS } from "@/lib/validation/inventory";
import { deleteExpense, saveExpense, saveExpenseCategory } from "./actions";

export default function ExpensesPage({ params, searchParams }: PageProps<"/t/[tenant]/expenses">) {
  return (
    <div className="max-w-6xl space-y-6">
      <PageHeader title="Expenses" description="Rent, salaries, electricity, repairs: everything the business pays for besides stock deliveries." />
      <Suspense fallback={<PageSkeleton />}><Expenses params={params} searchParams={searchParams} /></Suspense>
    </div>
  );
}

type Row = { id: string; category_id: string; branch_id: string | null; amount_minor: number; tax_minor: number; expense_date: string; payee: string | null;
  description: string | null; reference: string | null; payment_status: string; payment_method: string | null;
  expense_categories: { name: string } | null; branches: { name: string } | null };
const METHOD_LABEL: Record<string, string> = { cash: "Cash", bank_transfer: "Bank transfer", upi: "UPI", card: "Card", cheque: "Cheque", other: "Other" };
const CLASS_LABEL: Record<string, string> = { operating: "Running cost", payroll: "Staff cost", cogs: "Food / stock cost", non_operating: "Other (not running)" };

async function Expenses({ params, searchParams }: Pick<PageProps<"/t/[tenant]/expenses">, "params" | "searchParams">) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await requireStaff(slug, "expenses.view");
  const { data: bp } = await ctx.db.from("business_profile").select("timezone").eq("tenant_id", ctx.tenant.id).maybeSingle();
  const today = zonedDate(new Date(requestTime()).toISOString(), bp?.timezone ?? "Asia/Kolkata");
  const month = typeof sp.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month) ? sp.month : today.slice(0, 7);
  const [y, m] = month.split("-").map(Number);
  const start = `${month}-01`;
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
  const nextMonth = next.slice(0, 7);

  const [{ data, error }, { data: cats }, branches, { data: receipts }] = await Promise.all([
    ctx.db.from("expenses").select(`id, category_id, branch_id, amount_minor, tax_minor, expense_date, payee, description, reference, payment_status, payment_method,
        expense_categories ( name ), branches ( name )`)
      .eq("tenant_id", ctx.tenant.id).is("deleted_at", null).gte("expense_date", start).lt("expense_date", next)
      .order("expense_date", { ascending: false }).order("created_at", { ascending: false }).returns<Row[]>(),
    ctx.db.from("expense_categories").select("id, name, cost_class, is_active").eq("tenant_id", ctx.tenant.id).eq("is_active", true).order("name"),
    staffBranches(ctx),
    ctx.can("purchases.view")
      ? ctx.db.from("goods_receipt_items").select("quantity, unit_cost_minor, goods_receipts!inner ( received_at, status )").eq("tenant_id", ctx.tenant.id)
        .eq("goods_receipts.status", "posted").gte("goods_receipts.received_at", start).lt("goods_receipts.received_at", next)
        .returns<{ quantity: number; unit_cost_minor: number }[]>()
      : Promise.resolve({ data: null }),
  ]);
  if (error) return <Alert tone="danger">Expenses could not be loaded.</Alert>;
  const rows = data ?? [];
  const total = rows.reduce((s, r) => s + r.amount_minor + r.tax_minor, 0);
  const unpaid = rows.filter((r) => r.payment_status !== "paid").reduce((s, r) => s + r.amount_minor + r.tax_minor, 0);
  const byCat = new Map<string, number>();
  for (const r of rows) byCat.set(r.expense_categories?.name ?? "—", (byCat.get(r.expense_categories?.name ?? "—") ?? 0) + r.amount_minor + r.tax_minor);
  const stock = receipts ? receipts.reduce((s, r) => s + Math.round(Number(r.quantity) * r.unit_cost_minor), 0) : null;
  const can = ctx.can("expenses.manage");
  const editing = typeof sp.edit === "string" ? rows.find((r) => r.id === sp.edit) ?? null : null;
  const label = new Date(`${start}T00:00:00Z`).toLocaleString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 text-sm">
        <Link className="text-brand-700 hover:underline" href={`/t/${slug}/expenses?month=${prev}`}>← {prev}</Link>
        <span className="text-base font-semibold text-ink-900">{label}</span>
        {month < today.slice(0, 7) && <Link className="text-brand-700 hover:underline" href={`/t/${slug}/expenses?month=${nextMonth}`}>{nextMonth} →</Link>}
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="Expenses this month" value={formatMoney(total)} icon={Receipt} hint={`${rows.length} entries`} />
        <StatCard label="Not paid yet" value={formatMoney(unpaid)} />
        {stock !== null && <StatCard label="Stock deliveries this month" value={formatMoney(stock)} hint="From received goods (Purchasing)" />}
      </div>

      {can && (
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>{editing ? "Edit expense" : "Add an expense"}</CardTitle>
            {editing && <Link href={`/t/${slug}/expenses?month=${month}`} className="text-sm text-brand-700 hover:underline">Cancel</Link>}
          </CardHeader>
          <CardContent>
            <FormShell key={editing?.id ?? "new"} action={saveExpense.bind(null, slug, editing?.id ?? null)} submitLabel={editing ? "Save" : "Add expense"} className="grid gap-4 sm:grid-cols-3">
              <SelectField name="categoryId" label="Category" defaultValue={editing?.category_id} placeholder="Choose…" options={(cats ?? []).map((c) => ({ value: c.id, label: c.name }))} />
              <TextField name="amount" label="Amount ₹ (before tax)" defaultValue={editing ? String(editing.amount_minor / 100) : ""} inputMode="decimal" placeholder="25000" />
              <TextField name="tax" label="GST ₹ (optional)" defaultValue={editing?.tax_minor ? String(editing.tax_minor / 100) : ""} inputMode="decimal" />
              <TextField name="expenseDate" label="Date" type="date" defaultValue={editing?.expense_date ?? today} />
              <TextField name="payee" label="Paid to" defaultValue={editing?.payee} maxLength={120} placeholder="Landlord, TNEB…" />
              <SelectField name="branchId" label="Branch" defaultValue={editing?.branch_id ?? (ctx.branchIds ? branches[0]?.id : "")}
                placeholder={ctx.branchIds ? undefined : "Whole business"} options={branches.map((b) => ({ value: b.id, label: b.name }))} />
              <SelectField name="paymentStatus" label="Status" defaultValue={editing?.payment_status ?? "paid"} options={[
                { value: "paid", label: "Paid" }, { value: "unpaid", label: "Not paid yet" }, { value: "partially_paid", label: "Part paid" }]} />
              <SelectField name="paymentMethod" label="Paid by" defaultValue={editing?.payment_method ?? "cash"} placeholder="—"
                options={EXPENSE_METHODS.map((x) => ({ value: x, label: METHOD_LABEL[x] }))} />
              <TextField name="reference" label="Bill / ref no." defaultValue={editing?.reference} maxLength={60} />
              <TextField name="description" label="Note" defaultValue={editing?.description} maxLength={1000} className="sm:col-span-3" />
            </FormShell>
          </CardContent>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          {rows.length === 0 ? <EmptyState icon={Receipt} title="No expenses this month" /> : (
            <Table>
              <THead><TR><TH>Date</TH><TH>Expense</TH><TH>Status</TH><TH className="text-right">Amount</TH>{can && <TH />}</TR></THead>
              <TBody>
                {rows.map((r) => (
                  <TR key={r.id}>
                    <TD className="whitespace-nowrap text-ink-500">{r.expense_date}</TD>
                    <TD><span className="font-medium text-ink-900">{r.expense_categories?.name}</span>{r.payee && <span className="text-ink-700"> · {r.payee}</span>}
                      <div className="text-xs text-ink-500">{[r.branches?.name ?? "Whole business", r.reference, r.description].filter(Boolean).join(" · ")}</div></TD>
                    <TD>{r.payment_status === "paid" ? <Badge tone="success">Paid{r.payment_method ? ` · ${METHOD_LABEL[r.payment_method]}` : ""}</Badge>
                      : <Badge tone="warning">{r.payment_status === "unpaid" ? "Not paid" : "Part paid"}</Badge>}</TD>
                    <TD className="text-right tabular-nums">{formatMoney(r.amount_minor + r.tax_minor)}</TD>
                    {can && (
                      <TD className="text-right"><span className="inline-flex gap-1">
                        <Link className="px-2 py-1 text-sm text-brand-700 hover:underline" href={`/t/${slug}/expenses?month=${month}&edit=${r.id}`}>Edit</Link>
                        <ActionButton size="sm" variant="ghost" action={deleteExpense.bind(null, slug, r.id)} confirm="Delete this expense?">Delete</ActionButton>
                      </span></TD>
                    )}
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </Card>
        <div className="space-y-4">
          <Card>
            <CardHeader><CardTitle>By category</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm">
              {byCat.size === 0 ? <p className="text-ink-500">Nothing yet.</p> : [...byCat.entries()].sort((a, b) => b[1] - a[1]).map(([name, amt]) => (
                <div key={name}>
                  <div className="flex justify-between"><span>{name}</span><span className="tabular-nums">{formatMoney(amt)}</span></div>
                  <div className="mt-1 h-1.5 rounded-full bg-ink-50"><div className="h-1.5 rounded-full bg-brand-600" style={{ width: `${Math.max(2, Math.round((amt / total) * 100))}%` }} /></div>
                </div>
              ))}
            </CardContent>
          </Card>
          {can && (
            <Card>
              <CardHeader><CardTitle>New category</CardTitle></CardHeader>
              <CardContent>
                <FormShell action={saveExpenseCategory.bind(null, slug)} submitLabel="Add category">
                  <TextField name="name" label="Name" maxLength={60} placeholder="Gas cylinder" />
                  <SelectField name="costClass" label="Type" defaultValue="operating" options={Object.entries(CLASS_LABEL).map(([value, l]) => ({ value, label: l }))} />
                </FormShell>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
