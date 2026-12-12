import { Suspense } from "react";
import Link from "next/link";
import { Armchair, Printer, QrCode } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { EmptyState } from "@/components/ui/empty-state";
import { ActionButton } from "@/components/action-button";
import { FormShell, TextField } from "@/components/form-kit";
import { requireStaff } from "@/lib/auth/tenant";
import { cn } from "@/lib/utils";
import { addTables, clearTable, regenerateBranchQr, regenerateTableQr, saveTable } from "./actions";
import { loadBranchScope, naturalSort, type TableRow } from "./data";

export default function TablesPage({ params, searchParams }: PageProps<"/t/[tenant]/tables">) {
  return (
    <div className="max-w-6xl space-y-6">
      <Suspense fallback={<PageSkeleton />}><Tables params={params} searchParams={searchParams} /></Suspense>
    </div>
  );
}

const STATUS: Record<string, { tone: BadgeTone; label: string }> = {
  available: { tone: "success", label: "Available" }, occupied: { tone: "warning", label: "Occupied" },
  reserved: { tone: "info", label: "Reserved" }, out_of_service: { tone: "neutral", label: "Out of service" },
};

async function Tables({ params, searchParams }: Pick<PageProps<"/t/[tenant]/tables">, "params" | "searchParams">) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await requireStaff(slug, "tables.view");
  const { branches, branch } = await loadBranchScope(ctx, sp.b);
  const can = ctx.can("tables.manage");

  if (!branch) {
    return <Card><EmptyState icon={Armchair} title="No active branch" description="Tables belong to a branch. Activate or create one first." /></Card>;
  }
  const [{ data: tables }, { data: branchQrs }] = await Promise.all([
    ctx.db.from("restaurant_tables").select("id, branch_id, label, capacity, area, status, is_active, qr_codes ( id, token, is_active, created_at )")
      .eq("tenant_id", ctx.tenant.id).eq("branch_id", branch.id).eq("qr_codes.is_active", true).returns<TableRow[]>(),
    ctx.db.from("qr_codes").select("id, kind").eq("tenant_id", ctx.tenant.id).eq("branch_id", branch.id).is("table_id", null).eq("is_active", true),
  ]);
  const rows = naturalSort(tables ?? []);
  const hasKind = (k: string) => (branchQrs ?? []).some((q) => q.kind === k);
  const limit = ctx.plan.limits.tables;

  return (
    <>
      <PageHeader
        title="Tables & QR codes"
        description={limit != null ? `Your plan includes up to ${limit} tables.` : "Each table has its own QR code. Customers scan it to see the menu and order."}
        actions={rows.length > 0 && <Link href={`/t/${slug}/tables/print?b=${branch.id}`} className={buttonVariants({ variant: "secondary" })}><Printer />Print QR codes</Link>}
      />
      {branches.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {branches.map((b) => (
            <Link key={b.id} href={`/t/${slug}/tables?b=${b.id}`}
              className={cn("rounded-full border px-3 py-1 text-sm", b.id === branch.id ? "border-brand-700 bg-brand-700 text-white" : "border-ink-200 bg-white")}>
              {b.name}
            </Link>
          ))}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <Card>
          {rows.length === 0 ? (
            <EmptyState icon={Armchair} title="No tables yet" description="Add your tables and CafeOS creates a unique QR code for each one." />
          ) : (
            <Table>
              <THead><TR><TH>Table</TH><TH>Area</TH><TH>Seats</TH><TH>Status</TH><TH>QR code</TH>{can && <TH />}</TR></THead>
              <TBody>
                {rows.map((t) => {
                  const qr = t.qr_codes[0];
                  const st = t.is_active ? STATUS[t.status] ?? STATUS.available : { tone: "neutral" as const, label: "Inactive" };
                  return (
                    <TR key={t.id}>
                      <TD className="font-medium text-ink-900"><Link href={`/t/${slug}/tables/${t.id}`} className="hover:underline">{t.label}</Link></TD>
                      <TD>{t.area ?? "—"}</TD>
                      <TD>{t.capacity}</TD>
                      <TD><Badge tone={st.tone}>{st.label}</Badge></TD>
                      <TD>{qr ? <Link href={`/t/${slug}/tables/${t.id}`} className="inline-flex items-center gap-1 text-brand-700 hover:underline"><QrCode className="size-4" />View</Link> : <span className="text-ink-400">None</span>}</TD>
                      {can && (
                        <TD className="space-x-1 text-right">
                          {t.status === "occupied" && (
                            <ActionButton size="sm" variant="secondary" action={clearTable.bind(null, slug, t.id)}
                              confirm={`Clear ${t.label}? Do this after the guests have paid and left.`}>
                              Clear table
                            </ActionButton>
                          )}
                          {t.is_active && (
                            <ActionButton size="sm" variant="ghost" action={regenerateTableQr.bind(null, slug, t.id)}
                              confirm={qr ? `Issue a new QR for ${t.label}? The printed code stops working immediately.` : undefined}>
                              {qr ? "New QR" : "Create QR"}
                            </ActionButton>
                          )}
                        </TD>
                      )}
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          )}
        </Card>

        <div className="space-y-6">
          {can && (
            <>
              <Card>
                <CardHeader><CardTitle>Add tables</CardTitle><CardDescription>Creates a range, e.g. T01 to T12.</CardDescription></CardHeader>
                <CardContent>
                  <FormShell action={addTables.bind(null, slug)} submitLabel="Add tables" className="grid grid-cols-3 gap-3">
                    <input type="hidden" name="branchId" value={branch.id} />
                    <TextField name="prefix" label="Prefix" defaultValue="T" />
                    <TextField name="from" label="From" defaultValue={rows.length + 1} inputMode="numeric" />
                    <TextField name="to" label="To" defaultValue={rows.length + 10} inputMode="numeric" />
                    <TextField name="capacity" label="Seats" defaultValue={4} inputMode="numeric" />
                    <TextField name="area" label="Area" placeholder="Indoor" className="col-span-2" />
                  </FormShell>
                </CardContent>
              </Card>
              <Card>
                <CardHeader><CardTitle>Add one table</CardTitle></CardHeader>
                <CardContent>
                  <FormShell action={saveTable.bind(null, slug, null)} submitLabel="Add table" className="grid grid-cols-2 gap-3">
                    <input type="hidden" name="branchId" value={branch.id} />
                    <input type="hidden" name="isActive" value="on" />
                    <TextField name="label" label="Label" placeholder="Patio 1" />
                    <TextField name="capacity" label="Seats" defaultValue={4} inputMode="numeric" />
                    <TextField name="area" label="Area" className="col-span-2" />
                  </FormShell>
                </CardContent>
              </Card>
            </>
          )}
          <Card>
            <CardHeader><CardTitle>Takeaway & counter</CardTitle><CardDescription>Branch-wide codes for orders not tied to a table.</CardDescription></CardHeader>
            <CardContent className="space-y-3 text-sm">
              {(["takeaway", "counter"] as const).map((k) => (
                <div key={k} className="flex items-center justify-between gap-2">
                  <span className="capitalize">{k} {hasKind(k) ? <Badge tone="success">Active</Badge> : <Badge>None</Badge>}</span>
                  {can && (
                    <ActionButton size="sm" variant="ghost" action={regenerateBranchQr.bind(null, slug, branch.id, k)}
                      confirm={hasKind(k) ? `Issue a new ${k} QR? The printed one stops working.` : undefined}>
                      {hasKind(k) ? "New QR" : "Create"}
                    </ActionButton>
                  )}
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}
