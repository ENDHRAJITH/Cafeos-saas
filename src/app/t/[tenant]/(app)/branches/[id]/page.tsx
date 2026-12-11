import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ActionButton } from "@/components/action-button";
import { CheckboxField, FormShell, MoneyField, SelectField, TextField } from "@/components/form-kit";
import { requireStaff } from "@/lib/auth/tenant";
import { archiveBranch, saveBranch, saveBranchSettings, saveHours, saveStation } from "../actions";
import { HoursForm, type DayHours } from "../hours-form";

export default function BranchPage({ params }: PageProps<"/t/[tenant]/branches/[id]">) {
  return <Suspense fallback={<PageSkeleton />}><Branch params={params} /></Suspense>;
}

type BranchRow = { id: string; code: string; name: string; phone: string | null; address: string | null; city: string | null; timezone: string | null; is_active: boolean };
type SettingsRow = {
  accepts_qr_orders: boolean; accepts_takeaway: boolean; accepts_delivery: boolean; kitchen_auto_accept: boolean;
  cash_orders_require_staff: boolean; service_charge_bps: number; delivery_charge_minor: number; order_ready_mode: string | null;
};
type HoursRow = { weekday: number; opens_at: string | null; closes_at: string | null; is_closed: boolean };
type StationRow = { id: string; name: string; sort_order: number; is_active: boolean };

const READY_MODES = [
  { value: "counter", label: "Counter pickup screen" },
  { value: "whatsapp", label: "WhatsApp the customer" },
  { value: "table_delivery", label: "Staff deliver to the table" },
  { value: "combined", label: "WhatsApp + staff alert" },
];

async function Branch({ params }: { params: PageProps<"/t/[tenant]/branches/[id]">["params"] }) {
  const { tenant: slug, id } = await params;
  const ctx = await requireStaff(slug, "dashboard.view");
  const t = ctx.tenant.id;
  const [{ data: b }, { data: s }, { data: hours }, { data: stations }] = await Promise.all([
    ctx.db.from("branches").select("id, code, name, phone, address, city, timezone, is_active").eq("tenant_id", t).eq("id", id).is("deleted_at", null).maybeSingle<BranchRow>(),
    ctx.db.from("branch_settings").select("*").eq("tenant_id", t).eq("branch_id", id).maybeSingle<SettingsRow>(),
    ctx.db.from("business_hours").select("weekday, opens_at, closes_at, is_closed").eq("tenant_id", t).eq("branch_id", id).order("weekday").returns<HoursRow[]>(),
    ctx.can("kitchen.view") || ctx.can("settings.manage")
      ? ctx.db.from("kitchen_stations").select("id, name, sort_order, is_active").eq("tenant_id", t).eq("branch_id", id).order("sort_order").returns<StationRow[]>()
      : Promise.resolve({ data: [] as StationRow[] }),
  ]);
  if (!b) notFound();

  const canBranch = ctx.can("branches.manage");
  const canSettings = ctx.can("settings.manage");
  const days: DayHours[] = Array.from({ length: 7 }, (_, d) => {
    const h = (hours ?? []).find((x) => x.weekday === d && !x.is_closed);
    const configured = (hours ?? []).some((x) => x.weekday === d);
    return h ? { open: true, from: h.opens_at!.slice(0, 5), to: h.closes_at!.slice(0, 5) } : { open: !configured, from: "09:00", to: "22:00" };
  });

  return (
    <div className="max-w-4xl space-y-6">
      <Link href={`/t/${slug}/branches`} className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-ink-800"><ArrowLeft className="size-4" />Branches</Link>
      <PageHeader
        title={b.name}
        eyebrow={<span className="font-mono">{b.code}</span>}
        actions={b.is_active ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>}
      />

      <Card>
        <CardHeader><CardTitle>Details</CardTitle></CardHeader>
        <CardContent>
          <FormShell action={saveBranch.bind(null, slug, b.id)} disabled={!canBranch} className="grid gap-4 sm:grid-cols-2"
            footer={canBranch && <ActionButton variant="ghost" action={archiveBranch.bind(null, slug, b.id)} confirm={`Archive ${b.name}? Its history is kept.`}>Archive branch</ActionButton>}>
            <TextField name="name" label="Name" defaultValue={b.name} required />
            <TextField name="code" label="Short code" defaultValue={b.code} required />
            <TextField name="phone" label="Phone" defaultValue={b.phone} type="tel" hint="+91…" />
            <TextField name="city" label="City" defaultValue={b.city} />
            <TextField name="address" label="Address" defaultValue={b.address} className="sm:col-span-2" />
            <TextField name="timezone" label="Time zone" defaultValue={b.timezone} placeholder="Business default" hint="e.g. Asia/Kolkata" />
            <CheckboxField name="isActive" label="Active" hint="Inactive branches take no orders." defaultChecked={b.is_active} className="self-end" />
          </FormShell>
        </CardContent>
      </Card>

      {s && (
        <Card>
          <CardHeader><CardTitle>Ordering</CardTitle><CardDescription>How this branch takes and fulfils orders.</CardDescription></CardHeader>
          <CardContent>
            <FormShell action={saveBranchSettings.bind(null, slug, b.id)} disabled={!canSettings}>
              <div className="grid gap-3 sm:grid-cols-2">
                <CheckboxField name="acceptsQrOrders" label="Table QR orders" defaultChecked={s.accepts_qr_orders} />
                <CheckboxField name="acceptsTakeaway" label="Takeaway orders" defaultChecked={s.accepts_takeaway} />
                <CheckboxField name="acceptsDelivery" label="Delivery orders" defaultChecked={s.accepts_delivery} />
                <CheckboxField name="kitchenAutoAccept" label="Kitchen auto-accepts paid orders" defaultChecked={s.kitchen_auto_accept} />
                <CheckboxField name="cashOrdersRequireStaff" label="Cash orders need staff confirmation" hint="Recommended: unpaid QR orders never reach the kitchen on their own." defaultChecked={s.cash_orders_require_staff} />
              </div>
              <div className="grid gap-4 sm:grid-cols-3">
                <TextField name="serviceChargePercent" label="Service charge (%)" inputMode="decimal" defaultValue={(s.service_charge_bps / 100).toString()} />
                <MoneyField name="deliveryCharge" label="Delivery charge" defaultMinor={s.delivery_charge_minor} />
                <SelectField name="orderReadyMode" label="When an order is ready" defaultValue={s.order_ready_mode ?? ""} placeholder="Business default" options={READY_MODES} />
              </div>
            </FormShell>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader><CardTitle>Opening hours</CardTitle><CardDescription>QR ordering is closed outside these hours.</CardDescription></CardHeader>
        <CardContent><HoursForm action={saveHours.bind(null, slug, b.id)} initial={days} disabled={!canSettings} /></CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Kitchen stations</CardTitle><CardDescription>Route items to the right screen, e.g. Grill or Beverages.</CardDescription></CardHeader>
        <CardContent className="space-y-4">
          {(stations ?? []).map((st) => (
            <FormShell key={st.id} action={saveStation.bind(null, slug, st.id)} disabled={!canSettings} submitLabel="Save" inline>
              <input type="hidden" name="branchId" value={b.id} />
              <TextField name="name" label="Name" defaultValue={st.name} className="min-w-48 flex-1" />
              <TextField name="sortOrder" label="Order" defaultValue={st.sort_order} inputMode="numeric" className="w-24" />
              <CheckboxField name="isActive" label="Active" defaultChecked={st.is_active} className="pb-2" />
            </FormShell>
          ))}
          {canSettings && (
            <FormShell action={saveStation.bind(null, slug, null)} submitLabel="Add station" inline>
              <input type="hidden" name="branchId" value={b.id} />
              <input type="hidden" name="isActive" value="on" />
              <input type="hidden" name="sortOrder" value={(stations?.length ?? 0) * 10} />
              <TextField name="name" label="New station" placeholder="Beverages" className="min-w-48 flex-1" />
            </FormShell>
          )}
          {!canSettings && (stations ?? []).length === 0 && <p className="text-sm text-ink-500">No stations yet.</p>}
        </CardContent>
      </Card>
    </div>
  );
}
