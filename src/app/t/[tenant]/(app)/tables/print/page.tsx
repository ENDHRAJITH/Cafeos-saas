import { Suspense } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Alert } from "@/components/ui/alert";
import { requireStaff } from "@/lib/auth/tenant";
import { qrSvg, qrUrl } from "@/lib/qr";
import { loadBranchScope, naturalSort } from "../data";
import { PrintButton } from "./print-button";

export default function PrintQrPage({ params, searchParams }: PageProps<"/t/[tenant]/tables/print">) {
  return <Suspense fallback={<PageSkeleton />}><Sheet params={params} searchParams={searchParams} /></Suspense>;
}

type Qr = { id: string; token: string; kind: "table" | "takeaway" | "counter"; restaurant_tables: { label: string; is_active: boolean } | null };

async function Sheet({ params, searchParams }: Pick<PageProps<"/t/[tenant]/tables/print">, "params" | "searchParams">) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await requireStaff(slug, "tables.view");
  const { branch } = await loadBranchScope(ctx, sp.b);
  if (!branch) return <Alert tone="warning">No active branch.</Alert>;
  const { data } = await ctx.db.from("qr_codes").select("id, token, kind, restaurant_tables ( label, is_active )")
    .eq("tenant_id", ctx.tenant.id).eq("branch_id", branch.id).eq("is_active", true).returns<Qr[]>();
  const codes = (data ?? []).filter((q) => q.kind !== "table" || q.restaurant_tables?.is_active)
    .map((q) => ({ ...q, label: q.kind === "table" ? q.restaurant_tables!.label : q.kind === "takeaway" ? "Takeaway" : "Order at counter" }));
  const cards = await Promise.all(naturalSort(codes).map(async (q) => ({ ...q, svg: await qrSvg(qrUrl(slug, q.token)) })));

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between print:hidden">
        <Link href={`/t/${slug}/tables?b=${branch.id}`} className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-ink-800"><ArrowLeft className="size-4" />Tables</Link>
        <PrintButton />
      </div>
      <p className="text-sm text-ink-500 print:hidden">{cards.length} codes for {branch.name}. Each card is about 6 cm wide; cut along the borders.</p>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 print:grid-cols-3 print:gap-3">
        {cards.map((c) => (
          <div key={c.id} className="flex break-inside-avoid flex-col items-center gap-2 rounded-xl border-2 border-dashed border-ink-200 bg-surface p-4 text-center">
            <p className="text-sm font-semibold text-brand-800">{ctx.tenant.displayName}</p>
            {/* SVG generated server-side by the qrcode library from our own URL */}
            <div className="w-40 [&_svg]:h-auto [&_svg]:w-full" dangerouslySetInnerHTML={{ __html: c.svg }} />
            <p className="text-lg font-bold">{c.label}</p>
            <p className="text-xs text-ink-500">Scan to see the menu and order</p>
          </div>
        ))}
      </div>
    </div>
  );
}
