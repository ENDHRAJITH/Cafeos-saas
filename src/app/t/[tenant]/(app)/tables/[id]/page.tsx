import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Download } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { buttonVariants } from "@/components/ui/button";
import { ActionButton } from "@/components/action-button";
import { CheckboxField, FormShell, TextField } from "@/components/form-kit";
import { requireStaff } from "@/lib/auth/tenant";
import { qrSvg, qrUrl } from "@/lib/qr";
import { formatDateTime } from "@/lib/utils";
import { deleteTable, regenerateTableQr, saveTable } from "../actions";
import type { TableRow } from "../data";

export default function TablePage({ params }: PageProps<"/t/[tenant]/tables/[id]">) {
  return <Suspense fallback={<PageSkeleton />}><TableDetail params={params} /></Suspense>;
}

async function TableDetail({ params }: { params: PageProps<"/t/[tenant]/tables/[id]">["params"] }) {
  const { tenant: slug, id } = await params;
  const ctx = await requireStaff(slug, "tables.view");
  const { data: t } = await ctx.db.from("restaurant_tables")
    .select("id, branch_id, label, capacity, area, status, is_active, branches ( name ), qr_codes ( id, token, is_active, created_at )")
    .eq("tenant_id", ctx.tenant.id).eq("id", id).eq("qr_codes.is_active", true)
    .maybeSingle<TableRow & { branches: { name: string } | null }>();
  if (!t) notFound();
  const can = ctx.can("tables.manage");
  const qr = t.qr_codes[0];
  const url = qr ? qrUrl(slug, qr.token) : null;
  const svg = url ? await qrSvg(url) : null;

  return (
    <div className="max-w-4xl space-y-6">
      <Link href={`/t/${slug}/tables?b=${t.branch_id}`} className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-ink-800"><ArrowLeft className="size-4" />Tables</Link>
      <PageHeader title={`Table ${t.label}`} eyebrow={t.branches?.name} />
      <div className="grid gap-6 md:grid-cols-[1fr_300px]">
        <Card>
          <CardHeader><CardTitle>Details</CardTitle></CardHeader>
          <CardContent>
            <FormShell action={saveTable.bind(null, slug, t.id)} disabled={!can} className="grid gap-4 sm:grid-cols-2"
              footer={<ActionButton variant="ghost" action={deleteTable.bind(null, slug, t.id)} confirm={`Delete table ${t.label}?`}>Delete</ActionButton>}>
              <input type="hidden" name="branchId" value={t.branch_id} />
              <TextField name="label" label="Label" defaultValue={t.label} />
              <TextField name="capacity" label="Seats" defaultValue={t.capacity} inputMode="numeric" />
              <TextField name="area" label="Area" defaultValue={t.area} />
              <CheckboxField name="isActive" label="In use" hint="Turning this off disables the table's QR code." defaultChecked={t.is_active} className="self-end pb-2" />
            </FormShell>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>QR code</CardTitle>
            {qr && <CardDescription>Issued {formatDateTime(qr.created_at)}</CardDescription>}
          </CardHeader>
          <CardContent className="space-y-3">
            {svg ? (
              <>
                {/* SVG generated server-side by the qrcode library from our own URL */}
                <div className="mx-auto w-56 [&_svg]:h-auto [&_svg]:w-full" dangerouslySetInnerHTML={{ __html: svg }} />
                <p className="break-all text-center font-mono text-[11px] text-ink-500">{url}</p>
                <a href={`/t/${slug}/qr/${qr!.id}?download=1`} className={buttonVariants({ variant: "secondary", className: "w-full" })}><Download />Download SVG</a>
              </>
            ) : (
              <p className="text-sm text-ink-500">{t.is_active ? "No QR code yet." : "Inactive tables have no QR code."}</p>
            )}
            {can && t.is_active && (
              <ActionButton variant="ghost" className="w-full" action={regenerateTableQr.bind(null, slug, t.id)}
                confirm={qr ? "Issue a new QR? The printed code stops working immediately." : undefined}>
                {qr ? "Replace QR code" : "Create QR code"}
              </ActionButton>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
