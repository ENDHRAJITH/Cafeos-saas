import { Suspense } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { PageSkeleton } from "@/components/ui/skeleton";
import { requireStaff } from "@/lib/auth/tenant";
import { dataPlaneAdmin } from "@/lib/tenancy/resolve";
import { formatMoney } from "@/domain/money";
import { splitTax } from "@/domain/pricing/tax-split";
import { PrintButton } from "../../../tables/print/print-button";

export default function ReceiptPage({ params }: PageProps<"/t/[tenant]/orders/[id]/receipt">) {
  return <Suspense fallback={<PageSkeleton />}><Receipt params={params} /></Suspense>;
}

type Order = {
  id: string; branch_id: string; order_number: number; business_date: string; placed_at: string; order_type: string; source: string;
  status: string; payment_status: string; customer_name: string | null; currency: string;
  subtotal_minor: number; coupon_discount_minor: number; loyalty_discount_minor: number; loyalty_points_redeemed: number;
  coupons: { name: string; code: string; auto_apply: boolean } | null; tax_minor: number; tax_inclusive: boolean; service_charge_minor: number; round_off_minor: number; total_minor: number;
  restaurant_tables: { label: string } | null;
  order_items: { id: string; product_name: string; variant_name: string | null; quantity: number; unit_price_minor: number;
    addons_total_minor: number; line_subtotal_minor: number; tax_rate_bps: number; tax_minor: number;
    order_item_addons: { addon_name: string }[] }[];
};
type Payment = { id: string; method: string; amount_minor: number; status: string };
type Profile = { display_name: string; legal_name: string | null; tax_registration_no: string | null; address_line1: string | null;
  address_line2: string | null; city: string | null; state: string | null; postal_code: string | null; phone: string | null; receipt_footer: string | null };

async function Receipt({ params }: { params: PageProps<"/t/[tenant]/orders/[id]/receipt">["params"] }) {
  const { tenant: slug, id } = await params;
  const ctx = await requireStaff(slug, "orders.view");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return <Alert tone="danger">Bill not found.</Alert>;
  // RLS (orders.view + branch access) decides whether this staff member can see the bill.
  const { data: o } = await ctx.db.from("orders")
    .select(`id, branch_id, order_number, business_date, placed_at, order_type, source, status, payment_status, customer_name, currency,
      subtotal_minor, coupon_discount_minor, loyalty_discount_minor, loyalty_points_redeemed, coupons ( name, code, auto_apply ),
      tax_minor, tax_inclusive, service_charge_minor, round_off_minor, total_minor, restaurant_tables ( label ),
      order_items ( id, product_name, variant_name, quantity, unit_price_minor, addons_total_minor, line_subtotal_minor, tax_rate_bps, tax_minor,
        order_item_addons ( addon_name ) )`)
    .eq("tenant_id", ctx.tenant.id).eq("id", id).maybeSingle<Order>();
  if (!o || !ctx.tenant.dataPlane) return <Alert tone="danger">Bill not found.</Alert>;

  // Header details are not sensitive but are behind dashboard.view in RLS; read them with the
  // service role now that the staff member is authorized for this bill.
  const admin = await dataPlaneAdmin(ctx.tenant.dataPlane);
  const [{ data: profile }, { data: branch }, { data: taxes }, payments] = await Promise.all([
    admin.from("business_profile").select("display_name, legal_name, tax_registration_no, address_line1, address_line2, city, state, postal_code, phone, receipt_footer")
      .eq("tenant_id", ctx.tenant.id).maybeSingle<Profile>(),
    admin.from("branches").select("name, address, city, phone, timezone").eq("tenant_id", ctx.tenant.id).eq("id", o.branch_id).maybeSingle(),
    admin.from("tax_settings").select("rate_bps, components").eq("tenant_id", ctx.tenant.id),
    ctx.can("payments.view")
      ? ctx.db.from("payments").select("id, method, amount_minor, status").eq("order_id", o.id).eq("status", "captured").returns<Payment[]>()
      : Promise.resolve({ data: [] as Payment[] }),
  ]);

  const money = (m: number) => formatMoney(m, o.currency);
  const byRate = new Map<number, number>();
  for (const it of o.order_items) if (it.tax_minor > 0) byRate.set(it.tax_rate_bps, (byRate.get(it.tax_rate_bps) ?? 0) + it.tax_minor);
  const taxLines = [...byRate.entries()].sort((a, b) => a[0] - b[0]).flatMap(([rate, amount]) => {
    const comps = (taxes ?? []).find((t) => t.rate_bps === rate && Array.isArray(t.components) && t.components.length > 0)?.components ?? [];
    return splitTax(amount, rate, comps);
  });
  const where = o.restaurant_tables ? `Table ${o.restaurant_tables.label}` : o.order_type === "takeaway" ? "Takeaway" : o.order_type === "dine_in" ? "Dine-in" : "Counter";
  const address = [profile?.address_line1, profile?.address_line2, profile?.city, profile?.state, profile?.postal_code].filter(Boolean).join(", ");
  const placed = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: branch?.timezone ?? "Asia/Kolkata" }).format(new Date(o.placed_at));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between print:hidden">
        <Link href={`/t/${slug}/orders`} className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-ink-800"><ArrowLeft className="size-4" />Orders</Link>
        <PrintButton />
      </div>
      <article className="theme-fixed mx-auto w-full max-w-[80mm] bg-white p-4 font-mono text-[12px] leading-snug text-black shadow-card print:max-w-none print:p-0 print:shadow-none" aria-label="Receipt">
        <header className="text-center">
          <h1 className="text-base font-bold">{profile?.display_name ?? ctx.tenant.displayName}</h1>
          {profile?.legal_name && <p>{profile.legal_name}</p>}
          {address && <p>{address}</p>}
          {branch?.name && <p>{branch.name}{branch.address ? ` · ${branch.address}` : ""}</p>}
          {(branch?.phone ?? profile?.phone) && <p>Ph: {branch?.phone ?? profile?.phone}</p>}
          {profile?.tax_registration_no && <p>GSTIN: {profile.tax_registration_no}</p>}
        </header>
        <hr className="my-2 border-dashed border-black" />
        <p className="flex justify-between"><span>Bill #{o.order_number}</span><span>{o.business_date}</span></p>
        <p className="flex justify-between"><span>{where}</span><span>{placed}</span></p>
        {o.customer_name && <p>Customer: {o.customer_name}</p>}
        <hr className="my-2 border-dashed border-black" />
        <table className="w-full">
          <thead><tr className="text-left"><th className="font-normal">Item</th><th className="text-right font-normal">Qty</th><th className="text-right font-normal">Amt</th></tr></thead>
          <tbody>
            {o.order_items.map((it) => (
              <tr key={it.id} className="align-top">
                <td>
                  {it.product_name}{it.variant_name ? ` (${it.variant_name})` : ""}
                  {it.order_item_addons.length > 0 && <span className="block pl-2">+ {it.order_item_addons.map((a) => a.addon_name).join(", ")}</span>}
                  <span className="block pl-2">@ {money(it.unit_price_minor + it.addons_total_minor)}</span>
                </td>
                <td className="text-right">{it.quantity}</td>
                <td className="text-right">{money(it.line_subtotal_minor)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <hr className="my-2 border-dashed border-black" />
        <dl className="space-y-0.5">
          <Row label="Subtotal" value={money(o.subtotal_minor)} />
          {o.coupon_discount_minor > 0 && <Row label={o.coupons?.auto_apply ? `Offer: ${o.coupons.name}` : `Coupon ${o.coupons?.code ?? ""}`} value={`-${money(o.coupon_discount_minor)}`} />}
          {o.loyalty_discount_minor > 0 && <Row label={`Points used (${o.loyalty_points_redeemed})`} value={`-${money(o.loyalty_discount_minor)}`} />}
          {taxLines.map((t) => <Row key={t.label} label={`${t.label}${o.tax_inclusive ? " (incl.)" : ""}`} value={money(t.amount)} />)}
          {o.service_charge_minor > 0 && <Row label="Service charge" value={money(o.service_charge_minor)} />}
          {o.round_off_minor !== 0 && <Row label="Round off" value={money(o.round_off_minor)} />}
          <Row label="TOTAL" value={money(o.total_minor)} strong />
        </dl>
        <hr className="my-2 border-dashed border-black" />
        {o.status === "cancelled" ? <p className="text-center font-bold">CANCELLED</p>
          : (payments.data ?? []).length > 0 ? (
            <dl>{(payments.data ?? []).map((p) => <Row key={p.id} label={`Paid · ${p.method.toUpperCase()}`} value={money(p.amount_minor)} />)}</dl>
          ) : <p className="text-center font-bold">{o.payment_status === "paid" ? "PAID" : "NOT PAID"}</p>}
        {profile?.receipt_footer && <p className="mt-3 whitespace-pre-line text-center">{profile.receipt_footer}</p>}
        <p className="mt-2 text-center">Thank you!</p>
      </article>
    </div>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return <div className={strong ? "flex justify-between text-sm font-bold" : "flex justify-between"}><dt>{label}</dt><dd>{value}</dd></div>;
}
