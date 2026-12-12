import { Suspense } from "react";
import Link from "next/link";
import { Tag } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { ActionButton } from "@/components/action-button";
import { Alert } from "@/components/ui/alert";
import { requireStaff } from "@/lib/auth/tenant";
import { zonedDate } from "@/lib/utils";
import { offerSummary } from "@/domain/promotions/promotions";
import { deleteCoupon, saveCoupon, setCouponActive } from "./actions";
import { CouponForm, type CouponFormValues } from "./coupon-form";

export default function OffersPage({ params, searchParams }: PageProps<"/t/[tenant]/offers">) {
  return (
    <div className="max-w-5xl space-y-6">
      <PageHeader title="Offers & coupons" description="Offers apply by themselves (happy hour, first order). Coupon codes work when a customer or cashier types them." />
      <Suspense fallback={<PageSkeleton />}><Offers params={params} searchParams={searchParams} /></Suspense>
    </div>
  );
}

type Row = {
  id: string; code: string; name: string; description: string | null; kind: "percent" | "flat"; value: number;
  max_discount_minor: number | null; min_order_minor: number; starts_at: string | null; ends_at: string | null;
  valid_days: number[] | null; valid_from: string | null; valid_to: string | null; channels: string[]; branch_ids: string[] | null;
  usage_limit_total: number | null; usage_limit_per_customer: number | null; first_order_only: boolean; auto_apply: boolean;
  is_active: boolean; created_at: string; coupon_redemptions: { count: number }[];
};

const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const hhmm = (t: string | null) => (t ? t.slice(0, 5) : "");
const major = (m: number | null) => (m === null || m === undefined ? "" : String(m / 100));

async function Offers({ params, searchParams }: Pick<PageProps<"/t/[tenant]/offers">, "params" | "searchParams">) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await requireStaff(slug, "loyalty.manage");
  const [{ data, error }, { data: branches }, { data: bp }] = await Promise.all([
    ctx.db.from("coupons").select(`id, code, name, description, kind, value, max_discount_minor, min_order_minor, starts_at, ends_at,
        valid_days, valid_from, valid_to, channels, branch_ids, usage_limit_total, usage_limit_per_customer, first_order_only, auto_apply,
        is_active, created_at, coupon_redemptions ( count )`)
      .eq("tenant_id", ctx.tenant.id).is("coupon_redemptions.reversed_at", null).order("created_at", { ascending: false }).returns<Row[]>(),
    ctx.db.from("branches").select("id, name").eq("tenant_id", ctx.tenant.id).is("deleted_at", null).order("name"),
    ctx.db.from("business_profile").select("timezone, currency").eq("tenant_id", ctx.tenant.id).maybeSingle(),
  ]);
  if (error) return <Alert tone="danger">Offers could not be loaded.</Alert>;
  const tz = bp?.timezone ?? "Asia/Kolkata";
  const currency = bp?.currency ?? "INR";
  const rows = data ?? [];
  const editing = typeof sp.edit === "string" ? rows.find((r) => r.id === sp.edit) ?? null : null;

  const values: CouponFormValues = editing ? {
    type: editing.auto_apply ? "offer" : "code", name: editing.name, code: editing.auto_apply ? "" : editing.code,
    description: editing.description ?? "", kind: editing.kind,
    percent: editing.kind === "percent" ? String(editing.value / 100) : "", amount: editing.kind === "flat" ? major(editing.value) : "",
    maxDiscount: major(editing.max_discount_minor), minOrder: editing.min_order_minor ? major(editing.min_order_minor) : "",
    startsOn: editing.starts_at ? zonedDate(editing.starts_at, tz) : "", endsOn: editing.ends_at ? zonedDate(editing.ends_at, tz, -1) : "",
    days: (editing.valid_days ?? []).map(String), fromTime: hhmm(editing.valid_from), toTime: hhmm(editing.valid_to),
    channels: editing.channels, branchIds: editing.branch_ids ?? [],
    usageLimitTotal: editing.usage_limit_total ? String(editing.usage_limit_total) : "",
    usageLimitPerCustomer: editing.usage_limit_per_customer ? String(editing.usage_limit_per_customer) : "",
    firstOrderOnly: editing.first_order_only, isActive: editing.is_active,
  } : {
    type: "offer", name: "", code: "", description: "", kind: "percent", percent: "", amount: "", maxDiscount: "", minOrder: "",
    startsOn: "", endsOn: "", days: [], fromTime: "", toTime: "", channels: ["qr", "pos"], branchIds: [],
    usageLimitTotal: "", usageLimitPerCustomer: "", firstOrderOnly: false, isActive: true,
  };

  return (
    <>
      <Card>
        <CardHeader className="flex-row items-center justify-between">
          <CardTitle>{editing ? `Edit: ${editing.name}` : "New offer or coupon"}</CardTitle>
          {editing && <Link href={`/t/${slug}/offers`} className="text-sm text-brand-700 hover:underline">Cancel editing</Link>}
        </CardHeader>
        <CardContent>
          <CouponForm key={editing?.id ?? "new"} action={saveCoupon.bind(null, slug, editing?.id ?? null)} values={values}
            branches={branches ?? []} editing={Boolean(editing)} />
          <p className="mt-3 text-xs text-ink-500">One offer or code per bill: a typed code replaces the automatic offer; otherwise the biggest offer applies.
            Loyalty points can be used on top at the counter.</p>
        </CardContent>
      </Card>

      {rows.length === 0 ? (
        <Card><EmptyState icon={Tag} title="No offers yet" description="Create a happy-hour offer or a coupon code above." /></Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {rows.map((c) => {
            const used = c.coupon_redemptions[0]?.count ?? 0;
            const when = [
              c.valid_days ? c.valid_days.map((d) => DAY[d]).join(", ") : null,
              c.valid_from ? `${hhmm(c.valid_from)}–${hhmm(c.valid_to)}` : null,
              c.starts_at || c.ends_at ? `${c.starts_at ? zonedDate(c.starts_at, tz) : "…"} → ${c.ends_at ? zonedDate(c.ends_at, tz, -1) : "…"}` : null,
            ].filter(Boolean).join(" · ");
            return (
              <Card key={c.id}>
                <CardContent className="space-y-2 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-semibold">{c.name}</p>
                      <p className="text-sm text-ink-700">{offerSummary({ kind: c.kind, value: c.value, maxDiscountMinor: c.max_discount_minor, minOrderMinor: c.min_order_minor }, currency)}</p>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <Badge tone={c.is_active ? "success" : "neutral"}>{c.is_active ? "Active" : "Off"}</Badge>
                      {c.auto_apply ? <Badge tone="info">Automatic offer</Badge> : <Badge><span className="font-mono">{c.code}</span></Badge>}
                    </div>
                  </div>
                  {c.description && <p className="text-xs text-ink-500">{c.description}</p>}
                  <p className="text-xs text-ink-500">
                    {when || "Any time"} · {c.channels.map((x) => (x === "qr" ? "QR" : "POS")).join(" + ")}
                    {c.first_order_only ? " · first order" : ""}
                    {c.usage_limit_per_customer ? ` · ${c.usage_limit_per_customer}× per customer` : ""}
                  </p>
                  <p className="text-xs">Used <b>{used}</b>{c.usage_limit_total ? ` of ${c.usage_limit_total}` : ""} time{used === 1 ? "" : "s"}</p>
                  <div className="flex flex-wrap items-start gap-2 pt-1">
                    <Link href={`/t/${slug}/offers?edit=${c.id}`} className="inline-flex h-8 items-center rounded-md px-3 text-sm text-brand-700 ring-1 ring-brand-200 hover:bg-brand-50">Edit</Link>
                    <ActionButton size="sm" variant="secondary" action={setCouponActive.bind(null, slug, c.id, !c.is_active)}>{c.is_active ? "Switch off" : "Switch on"}</ActionButton>
                    {used === 0 && <ActionButton size="sm" variant="ghost" action={deleteCoupon.bind(null, slug, c.id)} confirm={`Delete “${c.name}”?`}>Delete</ActionButton>}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}
