import { Suspense } from "react";
import type { Metadata } from "next";
import { timingSafeEqual } from "node:crypto";
import { connection } from "next/server";
import { Check, ChefHat, Clock, CookingPot, PartyPopper, XCircle } from "lucide-react";
import { AuthCard } from "@/components/auth-card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMoney } from "@/domain/money";
import { dataPlaneAdmin, isTenantOperational, resolveTenantBySlug } from "@/lib/tenancy/resolve";
import { IDEMPOTENCY_KEY_RE } from "@/lib/validation/ordering";
import { cn } from "@/lib/utils";
import { AutoRefresh } from "@/components/auto-refresh";
import { qrSvg } from "@/lib/qr";
import { buildUpiUri, isValidVpa } from "@/domain/payments/upi";
import { claimUpiPaid, startOnlinePayment } from "./actions";
import { UpiPay } from "./upi-pay";
import { OnlinePay } from "./online-pay";
import { rateLimit } from "@/lib/rate-limit";
import { loadGateway, syncGatewayOrder } from "@/lib/payments/gateway";
import { ThemeToggle } from "@/components/theme-toggle";

export const metadata: Metadata = { title: "Your order", robots: { index: false, follow: false } };

/**
 * Customer order tracking. Access needs the order id AND the secret checkout
 * key the customer's phone generated (it is in the link they were sent to),
 * so order ids alone reveal nothing.
 */
export default function OrderStatusPage({ params, searchParams }: PageProps<"/order/[tenant]/o/[id]">) {
  return (
    <Suspense fallback={<main className="mx-auto max-w-lg space-y-3 p-4"><Skeleton className="h-24" /><Skeleton className="h-48" /></main>}>
      <Status params={params} searchParams={searchParams} />
    </Suspense>
  );
}

type OrderRow = {
  id: string; order_number: number; status: string; payment_status: string; order_type: string;
  customer_name: string | null; customer_phone: string | null; idempotency_key: string; placed_at: string; total_minor: number; subtotal_minor: number;
  tax_minor: number; tax_inclusive: boolean; service_charge_minor: number; currency: string; cancel_reason: string | null;
  discount_minor: number; customer_id: string | null; coupons: { name: string } | null;
  branches: { name: string } | null; restaurant_tables: { label: string } | null;
  qr_codes: { token: string; is_active: boolean } | null;
  order_items: { id: string; product_name: string; variant_name: string | null; quantity: number; line_subtotal_minor: number;
    notes: string | null; order_item_addons: { addon_name: string }[] }[];
};

const STEPS = [
  { key: "placed", label: "Order received", icon: Clock },
  { key: "confirmed", label: "Confirmed", icon: Check },
  { key: "preparing", label: "Being prepared", icon: CookingPot },
  { key: "ready", label: "Ready", icon: ChefHat },
  { key: "completed", label: "Enjoy your meal", icon: PartyPopper },
] as const;
const STEP_OF: Record<string, number> = { pending_payment: 0, confirmed: 1, accepted: 1, preparing: 2, ready: 3, completed: 4 };

function keysMatch(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

async function Status({ params, searchParams }: Pick<PageProps<"/order/[tenant]/o/[id]">, "params" | "searchParams">) {
  await connection();
  const { tenant: slug, id } = await params;
  const k = (await searchParams).k;
  const key = typeof k === "string" ? k : "";
  const notFound = <AuthCard title="Order not found"><p className="text-center text-sm text-ink-700">Please check the link or ask a member of staff.</p></AuthCard>;
  if (!/^[0-9a-f-]{36}$/i.test(id) || !IDEMPOTENCY_KEY_RE.test(key)) return notFound;

  const tenant = await resolveTenantBySlug(slug);
  if (!tenant || !isTenantOperational(tenant) || !tenant.dataPlane) return notFound;
  const db = await dataPlaneAdmin(tenant.dataPlane);
  const load = () => db.from("orders")
    .select(`id, order_number, status, payment_status, order_type, customer_name, customer_phone, idempotency_key, placed_at, total_minor, subtotal_minor,
      tax_minor, tax_inclusive, service_charge_minor, currency, cancel_reason, discount_minor, customer_id, coupons ( name ),
      branches ( name ), restaurant_tables ( label ), qr_codes ( token, is_active ),
      order_items ( id, product_name, variant_name, quantity, line_subtotal_minor, notes, order_item_addons ( addon_name ) )`)
    .eq("tenant_id", tenant.id).eq("id", id).eq("source", "qr").maybeSingle<OrderRow>();
  let { data: o } = await load();
  if (!o || !keysMatch(o.idempotency_key, key)) return notFound;

  // Online (Cashfree / Razorpay) attempts. Coming back from the gateway proves
  // nothing by itself: the server asks the gateway what happened first.
  const returned = (await searchParams).paid === "1";
  const { data: attempts } = await db.from("payments")
    .select("provider, provider_order_id, status, failure_code, checkout_session, created_at")
    .eq("tenant_id", tenant.id).eq("order_id", o.id).in("provider", ["cashfree", "razorpay"]).order("created_at", { ascending: false }).limit(5)
    .returns<{ provider: string; provider_order_id: string; status: string; failure_code: string | null; checkout_session: string | null; created_at: string }[]>();
  const open = (attempts ?? []).find((a) => a.status === "created" && a.checkout_session);
  let checking = false;
  if (open && ["unpaid", "failed"].includes(o.payment_status)) {
    checking = returned;
    if (await rateLimit(`cf-sync:${o.id}`, 1, 4)) {
      try {
        const gw = await loadGateway(db, tenant.id, open.provider);
        if (gw) {
          const r = await syncGatewayOrder(db, tenant.id, gw, open.provider_order_id, "provider_fetch");
          if (r.result !== "pending") {
            checking = false;
            const again = await load();
            if (again.data) o = again.data;
          }
        }
      } catch (err) {
        console.error(JSON.stringify({ level: "warn", msg: "gateway sync on order page failed", tenant: tenant.id, error: String(err) }));
      }
    }
  }
  const lastAttempt = (attempts ?? [])[0];
  const onlineFailed = !checking && lastAttempt?.status === "failed" && !["superseded", "create_failed"].includes(lastAttempt.failure_code ?? "");

  const money = (m: number) => formatMoney(m, o.currency);
  const cancelled = o.status === "cancelled" || o.status === "refunded";
  const step = STEP_OF[o.status] ?? 0;
  const final = cancelled || o.status === "completed";
  const payable = !cancelled && o.total_minor > 0 && ["unpaid", "failed"].includes(o.payment_status);
  let upi: { uri: string; svg: string; vpa: string; payee: string } | null = null;
  let online: "cashfree" | "razorpay" | null = null;
  if (payable) {
    const { data: ps } = await db.from("payment_settings").select("upi_enabled, upi_vpa, upi_payee_name, cashfree_enabled, razorpay_enabled")
      .eq("tenant_id", tenant.id)
      .maybeSingle<{ upi_enabled: boolean; upi_vpa: string | null; upi_payee_name: string | null; cashfree_enabled: boolean; razorpay_enabled: boolean }>();
    online = ps?.cashfree_enabled ? "cashfree" : ps?.razorpay_enabled ? "razorpay" : null;
    if (ps?.upi_enabled && ps.upi_vpa && isValidVpa(ps.upi_vpa)) {
      const payee = ps.upi_payee_name ?? tenant.displayName;
      const uri = buildUpiUri({ vpa: ps.upi_vpa, payeeName: payee, amountMinor: o.total_minor, note: `Order ${o.order_number} ${tenant.displayName}` });
      upi = { uri, svg: await qrSvg(uri), vpa: ps.upi_vpa, payee };
    }
  }
  // Loyalty: points earned on this order, and the balance (this page is reachable only with the order's secret key).
  let points: { earned: number; balance: number } | null = null;
  if (o.customer_id && o.status === "completed") {
    const [{ data: earn }, { data: acct }] = await Promise.all([
      db.from("loyalty_transactions").select("points").eq("tenant_id", tenant.id).eq("source_key", `order:${o.id}:earn`).maybeSingle<{ points: number }>(),
      db.from("loyalty_accounts").select("points_balance").eq("tenant_id", tenant.id).eq("customer_id", o.customer_id).maybeSingle<{ points_balance: number }>(),
    ]);
    if (earn) points = { earned: earn.points, balance: acct?.points_balance ?? earn.points };
  }
  const where = o.restaurant_tables ? `Table ${o.restaurant_tables.label}` : o.order_type === "takeaway" ? "Takeaway" : "Counter";

  return (
    <main className="relative min-h-screen bg-cream-50 px-4 py-6">
      <ThemeToggle className="absolute right-2 top-2" />
      <div className="mx-auto max-w-lg space-y-4">
        <AutoRefresh active={!final || o.payment_status === "pending" || checking} seconds={checking ? 4 : 10} />
        <header className="text-center">
          <p className="text-sm text-ink-500">{tenant.displayName} · {o.branches?.name}</p>
          <h1 className="mt-1 text-2xl font-semibold">Order #{o.order_number}</h1>
          <p className="text-sm text-ink-500">{where}{o.customer_name ? ` · ${o.customer_name}` : ""}</p>
        </header>

        <section className="rounded-card bg-surface p-5 shadow-card" aria-live="polite">
          {cancelled ? (
            <div className="flex items-start gap-3 text-danger-700">
              <XCircle className="size-6 shrink-0" aria-hidden />
              <div>
                <p className="font-semibold">This order was cancelled</p>
                {o.cancel_reason && <p className="text-sm">{o.cancel_reason}</p>}
                <p className="mt-1 text-sm text-ink-700">Please speak to our staff if you have questions.</p>
              </div>
            </div>
          ) : (
            <>
              {o.status === "pending_payment" && (
                <p className="mb-4 rounded-lg bg-warning-50 p-3 text-sm text-warning-800">
                  Waiting for our staff to confirm your order. It goes to the kitchen once they do.
                </p>
              )}
              <ol className="space-y-3">
                {STEPS.map((s, i) => {
                  const done = i <= step;
                  const Icon = s.icon;
                  return (
                    <li key={s.key} className="flex items-center gap-3">
                      <span className={cn("grid size-8 place-items-center rounded-full", done ? "bg-primary text-white" : "bg-ink-50 text-ink-300")}>
                        <Icon className="size-4" aria-hidden />
                      </span>
                      <span className={cn("text-sm", done ? "font-medium text-ink-900" : "text-ink-500", i === step && "font-semibold")}>
                        {s.label}{i === step && !final ? " · now" : ""}
                      </span>
                    </li>
                  );
                })}
              </ol>
            </>
          )}
        </section>

        <section className="rounded-card bg-surface p-5 shadow-card">
          <h2 className="mb-2 font-semibold">Items</h2>
          <ul className="divide-y divide-ink-100 text-sm">
            {o.order_items.map((it) => (
              <li key={it.id} className="flex justify-between gap-3 py-2">
                <div>
                  <p>{it.quantity} × {it.product_name}{it.variant_name ? ` · ${it.variant_name}` : ""}</p>
                  {it.order_item_addons.length > 0 && <p className="text-xs text-ink-500">{it.order_item_addons.map((a) => a.addon_name).join(", ")}</p>}
                  {it.notes && <p className="text-xs italic text-ink-500">“{it.notes}”</p>}
                </div>
                <span>{money(it.line_subtotal_minor)}</span>
              </li>
            ))}
          </ul>
          <dl className="mt-2 space-y-1 border-t border-ink-100 pt-2 text-sm">
            {o.discount_minor > 0 && <div className="flex justify-between text-brand-700"><dt>{o.coupons ? `Offer: ${o.coupons.name}` : "Discount"}</dt><dd>− {money(o.discount_minor)}</dd></div>}
            {o.tax_minor > 0 && <div className="flex justify-between"><dt className="text-ink-500">{o.tax_inclusive ? "Taxes (included)" : "Taxes"}</dt><dd>{money(o.tax_minor)}</dd></div>}
            {o.service_charge_minor > 0 && <div className="flex justify-between"><dt className="text-ink-500">Service charge</dt><dd>{money(o.service_charge_minor)}</dd></div>}
            <div className="flex justify-between text-base font-semibold"><dt>Total</dt><dd>{money(o.total_minor)}</dd></div>
          </dl>
          <p className="mt-3 text-sm text-ink-700">
            {o.payment_status === "paid" ? "Paid. Thank you!"
              : o.payment_status === "pending" ? "Payment sent: waiting for our staff to confirm it."
              : cancelled ? null
              : checking ? "Confirming your online payment…"
              : upi || online ? "Not paid yet." : "Not paid yet: please pay at the counter or to our staff."}
          </p>
        </section>

        {points && (
          <section className="rounded-card bg-brand-50 p-4 text-sm text-brand-800 shadow-card">
            You earned <b>{points.earned} points</b> on this order. Your balance: <b>{points.balance} points</b>. Use them at the counter next time.
          </section>
        )}

        {o.payment_status === "pending" && !cancelled && (
          <section className="rounded-card bg-surface p-5 shadow-card" aria-live="polite">
            <p className="flex items-center gap-2 font-semibold"><Clock className="size-5 text-warning-700" aria-hidden /> Checking your payment</p>
            <p className="mt-1 text-sm text-ink-700">Our staff are checking that your UPI payment arrived. This page updates on its own.</p>
          </section>
        )}

        {checking && (
          <section className="rounded-card bg-surface p-5 shadow-card" aria-live="polite">
            <p className="flex items-center gap-2 font-semibold"><Clock className="size-5 text-warning-700" aria-hidden /> Confirming your payment</p>
            <p className="mt-1 text-sm text-ink-700">We&apos;re checking with the payment provider. This takes a few seconds and the page updates on its own.</p>
          </section>
        )}

        {online && payable && !checking && (
          <section className="rounded-card bg-surface p-5 shadow-card">
            <OnlinePay provider={online} amount={money(o.total_minor)} askPhone={online === "cashfree" && !o.customer_phone} retry={onlineFailed}
              start={startOnlinePayment.bind(null, slug, o.id, key)} />
          </section>
        )}

        {upi && !checking && (
          <section className="rounded-card bg-surface p-5 shadow-card">
            {online && <p className="mb-3 text-xs font-medium uppercase tracking-wide text-ink-500">Or pay directly by UPI</p>}
            <UpiPay uri={upi.uri} qrSvg={upi.svg} amount={money(o.total_minor)} payeeName={upi.payee} vpa={upi.vpa}
              retry={o.payment_status === "failed"} claim={claimUpiPaid.bind(null, slug, o.id, key)} />
          </section>
        )}

        {o.qr_codes?.is_active && !cancelled && (
          <a href={`/order/${slug}/${o.qr_codes.token}`} className="block text-center text-sm font-medium text-brand-700 underline">Order something else</a>
        )}
      </div>
    </main>
  );
}
