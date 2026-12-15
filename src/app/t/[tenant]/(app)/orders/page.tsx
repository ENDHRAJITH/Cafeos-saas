import { Suspense } from "react";
import Link from "next/link";
import { ClipboardList, CreditCard, MessageCircle, Printer } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent } from "@/components/ui/card";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { ActionButton } from "@/components/action-button";
import { AutoRefresh } from "@/components/auto-refresh";
import { requireStaff } from "@/lib/auth/tenant";
import { formatMoney } from "@/domain/money";
import { cn, requestTime } from "@/lib/utils";
import { loadBranchScope } from "../tables/data";
import { dataPlaneAdmin } from "@/lib/tenancy/resolve";
import { loadWhatsAppSettings } from "@/lib/whatsapp/config";
import { messageFor, renderMessage, waMeLink, type WhatsAppEvent } from "@/domain/notifications/whatsapp";
import { advanceOrder, confirmOrder, recordPayment } from "./actions";
import { CancelOrder, RefundPayment, RejectPaymentClaim } from "./cancel-order";

export default function OrdersPage({ params, searchParams }: PageProps<"/t/[tenant]/orders">) {
  return (
    <div className="max-w-6xl space-y-6">
      <Suspense fallback={<PageSkeleton />}><Orders params={params} searchParams={searchParams} /></Suspense>
    </div>
  );
}

type OrderRow = {
  id: string; order_number: number; status: string; payment_status: string; order_type: string; source: string;
  customer_id: string | null; idempotency_key: string; customer_name: string | null; customer_phone: string | null; notes: string | null; placed_at: string; total_minor: number;
  restaurant_tables: { label: string } | null;
  payments: { id: string; status: string; provider: string | null; customer_reference: string | null; claimed_at: string | null;
    amount_minor: number; refunded_minor: number; failure_code: string | null }[];
  order_items: { id: string; product_name: string; variant_name: string | null; quantity: number; notes: string | null;
    order_item_addons: { addon_name: string }[] }[];
};

const STATUS: Record<string, { tone: BadgeTone; label: string }> = {
  pending_payment: { tone: "warning", label: "Needs confirmation" },
  confirmed: { tone: "info", label: "Confirmed" },
  accepted: { tone: "info", label: "Accepted" },
  preparing: { tone: "info", label: "Preparing" },
  ready: { tone: "success", label: "Ready" },
  completed: { tone: "neutral", label: "Completed" },
  cancelled: { tone: "danger", label: "Cancelled" },
  refunded: { tone: "neutral", label: "Refunded" },
};
const NEXT_LABEL: Record<string, { label: string; perm: "kitchen.update" | "orders.update_status" }> = {
  confirmed: { label: "Accept", perm: "kitchen.update" },
  accepted: { label: "Start preparing", perm: "kitchen.update" },
  preparing: { label: "Mark ready", perm: "kitchen.update" },
  ready: { label: "Complete", perm: "orders.update_status" },
};
const PAYMENT: Record<string, { tone: BadgeTone; label: string }> = {
  paid: { tone: "success", label: "Paid" },
  unpaid: { tone: "neutral", label: "Unpaid" },
  pending: { tone: "warning", label: "UPI claimed" },
  failed: { tone: "danger", label: "Payment not found" },
  partially_refunded: { tone: "neutral", label: "Part refunded" },
  refunded: { tone: "neutral", label: "Refunded" },
};
const ACTIVE = ["pending_payment", "confirmed", "accepted", "preparing", "ready"];

/** Orders needing a person first: new orders waiting for confirmation, then UPI claims to check. */
function urgency(o: { status: string; payment_status: string }) {
  return (o.status === "pending_payment" ? 2 : 0) + (o.payment_status === "pending" ? 1 : 0);
}

function timeAgo(iso: string, now: number) {
  const mins = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000));
  return mins < 1 ? "just now" : mins < 60 ? `${mins} min ago` : `${Math.floor(mins / 60)} h ${mins % 60} min ago`;
}

async function Orders({ params, searchParams }: Pick<PageProps<"/t/[tenant]/orders">, "params" | "searchParams">) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const ctx = await requireStaff(slug, "orders.view");
  const { branches, branch } = await loadBranchScope(ctx, sp.b);
  const view = sp.view === "done" ? "done" : "active";

  if (!branch) return <Card><EmptyState icon={ClipboardList} title="No active branch" description="Orders belong to a branch." /></Card>;

  const now = requestTime();
  let query = ctx.db.from("orders")
    .select(`id, order_number, status, payment_status, order_type, source, customer_id, idempotency_key, customer_name, customer_phone, notes, placed_at, total_minor,
      restaurant_tables ( label ),
      payments ( id, status, provider, customer_reference, claimed_at, amount_minor, refunded_minor, failure_code ),
      order_items ( id, product_name, variant_name, quantity, notes, order_item_addons ( addon_name ) )`)
    .eq("tenant_id", ctx.tenant.id).eq("branch_id", branch.id);
  query = view === "active"
    ? query.in("status", ACTIVE).order("placed_at", { ascending: true }).limit(100)
    : query.not("status", "in", `(${ACTIVE.join(",")})`).gte("placed_at", new Date(now - 24 * 3600_000).toISOString())
      .order("placed_at", { ascending: false }).limit(100);
  const { data } = await query.returns<OrderRow[]>();
  const orders = (data ?? []).sort((a, b) => urgency(b) - urgency(a));
  const waiting = orders.filter((o) => o.status === "pending_payment").length;
  const qs = (v: string) => `?b=${branch.id}${v === "done" ? "&view=done" : ""}`;

  // Click-to-send WhatsApp: only for customers whose latest WhatsApp order-update consent is "granted".
  const wa = await whatsappLinks(ctx, slug, orders);

  return (
    <>
      <AutoRefresh active seconds={15} />
      <PageHeader title="Orders" description="New QR orders appear here automatically. This page refreshes every 15 seconds." />
      <div className="flex flex-wrap items-center gap-2">
        {branches.length > 1 && branches.map((b) => (
          <Link key={b.id} href={`/t/${slug}/orders?b=${b.id}`}
            className={cn("rounded-full px-3 py-1 text-sm", b.id === branch.id ? "bg-primary text-white" : "bg-cream-100 text-brand-800")}>{b.name}</Link>
        ))}
        <nav className="ml-auto flex gap-1 rounded-lg bg-ink-50 p-1 text-sm" aria-label="Order lists">
          {(["active", "done"] as const).map((v) => (
            <Link key={v} href={`/t/${slug}/orders${qs(v)}`} aria-current={view === v ? "page" : undefined}
              className={cn("rounded-md px-3 py-1", view === v ? "bg-surface font-medium shadow-sm" : "text-ink-500")}>
              {v === "active" ? `Open${waiting ? ` · ${waiting} new` : ""}` : "Finished (24 h)"}
            </Link>
          ))}
        </nav>
      </div>

      {orders.length === 0 ? (
        <Card><EmptyState icon={ClipboardList} title={view === "active" ? "No open orders" : "No finished orders in the last 24 hours"}
          description={view === "active" ? "Orders placed from table QR codes will show up here." : undefined} /></Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {orders.map((o) => {
            const s = STATUS[o.status] ?? { tone: "neutral" as const, label: o.status };
            const next = NEXT_LABEL[o.status];
            const pay = PAYMENT[o.payment_status] ?? { tone: "neutral" as const, label: o.payment_status };
            const claim = o.payments.find((p) => p.provider === "upi_direct" && p.status === "created");
            const canTakePayment = !["cancelled", "refunded"].includes(o.status) && ["unpaid", "pending", "failed"].includes(o.payment_status)
              && ctx.can("payments.record_manual");
            const total = formatMoney(o.total_minor);
            const where = o.restaurant_tables ? `Table ${o.restaurant_tables.label}` : o.order_type === "takeaway" ? "Takeaway" : o.order_type === "counter" ? "Counter" : o.order_type;
            return (
              <Card key={o.id} className={cn(o.status === "pending_payment" && "ring-2 ring-warning-600/40")}>
                <CardContent className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-lg font-semibold">#{o.order_number} · {where}</p>
                      <p className="text-xs text-ink-500">{timeAgo(o.placed_at, now)} · {o.source === "qr" ? "QR order" : o.source === "pos" ? "POS bill" : o.source.toUpperCase()}</p>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <Badge tone={s.tone}>{s.label}</Badge>
                      <Badge tone={pay.tone}>{pay.label}</Badge>
                    </div>
                  </div>
                  {(o.customer_name || o.customer_phone) && (
                    <p className="flex flex-wrap items-center gap-2 text-sm">{o.customer_name}{o.customer_phone ? ` · ${o.customer_phone}` : ""}
                      {wa.get(o.id) && (
                        <a href={wa.get(o.id)!.href} target="_blank" rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-700 ring-1 ring-brand-200 hover:bg-brand-100">
                          <MessageCircle className="size-3.5" aria-hidden />WhatsApp: {wa.get(o.id)!.label}</a>
                      )}
                    </p>
                  )}
                  <ul className="space-y-1 text-sm">
                    {o.order_items.map((it) => (
                      <li key={it.id}>
                        <span className="font-medium">{it.quantity} ×</span> {it.product_name}{it.variant_name ? ` (${it.variant_name})` : ""}
                        {it.order_item_addons.length > 0 && <span className="text-ink-500"> + {it.order_item_addons.map((a) => a.addon_name).join(", ")}</span>}
                        {it.notes && <span className="block text-xs italic text-ink-500">“{it.notes}”</span>}
                      </li>
                    ))}
                  </ul>
                  {o.notes && <p className="rounded-md bg-cream-100 p-2 text-sm">Note: {o.notes}</p>}
                  <p className="flex items-center justify-between text-sm font-semibold">{total}
                    <Link href={`/t/${slug}/orders/${o.id}/receipt`} className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline">
                      <Printer className="size-3.5" aria-hidden />Receipt</Link>
                  </p>
                  <OnlinePayments slug={slug} payments={o.payments} canRefund={ctx.can("payments.refund")} />
                  {canTakePayment && o.payment_status === "pending" && claim && (
                    <div className="space-y-2 rounded-lg bg-warning-50 p-3 text-sm text-warning-800">
                      <p>
                        <strong>Customer says they paid {total} by UPI</strong>
                        {claim.customer_reference ? <> · ref <span className="font-mono">{claim.customer_reference}</span></> : " · no reference given"}
                        {claim.claimed_at ? ` · ${timeAgo(claim.claimed_at, now)}` : ""}
                      </p>
                      <p className="text-xs">Check your UPI app or bank SMS before confirming.</p>
                      <div className="flex flex-wrap items-start gap-2">
                        <ActionButton size="sm" action={recordPayment.bind(null, slug, o.id, "upi")}
                          confirm={`Did ${total} for order #${o.order_number} arrive in your UPI account?`}>Payment received</ActionButton>
                        <RejectPaymentClaim slug={slug} orderId={o.id} />
                      </div>
                    </div>
                  )}
                  {canTakePayment && o.payment_status !== "pending" && (
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="text-ink-500">Record payment:</span>
                      {(["cash", "upi", "card"] as const).map((m) => (
                        <ActionButton key={m} size="sm" variant="outline" action={recordPayment.bind(null, slug, o.id, m)}
                          confirm={`Record ${total} received by ${m === "upi" ? "UPI" : m} for order #${o.order_number}?`}>
                          {m === "cash" ? "Cash" : m === "upi" ? "UPI" : "Card"}
                        </ActionButton>
                      ))}
                    </div>
                  )}
                  {ACTIVE.includes(o.status) && (
                    <div className="flex flex-wrap items-start gap-2 border-t border-ink-100 pt-3">
                      {o.status === "pending_payment" && ["unpaid", "failed"].includes(o.payment_status) && ctx.can("orders.update_status") && (
                        <ActionButton size="sm" action={confirmOrder.bind(null, slug, o.id)}>Confirm · pay later</ActionButton>
                      )}
                      {next && ctx.can(next.perm) && (
                        <ActionButton size="sm" variant="secondary" action={advanceOrder.bind(null, slug, o.id, o.status)}>{next.label}</ActionButton>
                      )}
                      {ctx.can("orders.cancel") && <CancelOrder slug={slug} orderId={o.id} />}
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}

const CAPTURED = ["captured", "partially_refunded", "refunded"];

/** Gateway (Cashfree / Razorpay) payments on an order: what was paid online, refunds, and anything staff must act on. */
function OnlinePayments({ slug, payments, canRefund }: { slug: string; payments: OrderRow["payments"]; canRefund: boolean }) {
  const online = payments.filter((p) => (p.provider === "cashfree" || p.provider === "razorpay") && (CAPTURED.includes(p.status) || p.status === "authorized"));
  if (online.length === 0) return null;
  const paidTwice = payments.filter((p) => CAPTURED.includes(p.status) && p.refunded_minor < p.amount_minor).length > 1;
  return (
    <div className="space-y-2 rounded-lg bg-info-50 p-3 text-sm text-info-700">
      {paidTwice && <p className="font-semibold text-danger-700">Paid twice. Refund the extra online payment.</p>}
      {online.map((p) => {
        const left = p.amount_minor - p.refunded_minor;
        return (
          <div key={p.id} className="space-y-1">
            <p className="flex flex-wrap items-center gap-x-2">
              <CreditCard className="size-4" aria-hidden />
              <span>Paid online ({p.provider === "razorpay" ? "Razorpay" : "Cashfree"}) · {formatMoney(p.amount_minor)}</span>
              {p.refunded_minor > 0 && <span className="text-xs">refunded {formatMoney(p.refunded_minor)}</span>}
            </p>
            {p.status === "authorized" && p.failure_code === "amount_mismatch" && (
              <p className="text-xs text-danger-700">{p.provider === "razorpay" ? "Razorpay" : "Cashfree"} reported a different amount. Check this payment in your {p.provider === "razorpay" ? "Razorpay" : "Cashfree"} dashboard.</p>
            )}
            {canRefund && CAPTURED.includes(p.status) && left > 0 && (
              <RefundPayment slug={slug} paymentId={p.id} remainingMinor={left} label={p.refunded_minor > 0 ? "Refund more" : "Refund"} />
            )}
          </div>
        );
      })}
    </div>
  );
}

const WA_EVENT: Record<string, { event: WhatsAppEvent; label: string }> = {
  confirmed: { event: "order_confirmed", label: "confirmed" }, accepted: { event: "order_confirmed", label: "confirmed" },
  preparing: { event: "order_confirmed", label: "confirmed" }, ready: { event: "order_ready", label: "ready" },
  cancelled: { event: "order_cancelled", label: "cancelled" },
};

async function whatsappLinks(ctx: Awaited<ReturnType<typeof requireStaff>>, slug: string, orders: OrderRow[]) {
  const out = new Map<string, { href: string; label: string }>();
  const candidates = orders.filter((o) => o.customer_phone && o.customer_id && WA_EVENT[o.status]);
  if (candidates.length === 0 || !ctx.tenant.dataPlane) return out;
  const settings = await loadWhatsAppSettings(ctx.db, ctx.tenant.id);
  if (settings.mode !== "click_to_chat") return out;
  // Consent is read with the service client after orders.view was checked: staff
  // without customers.view still need to know whether they may message this order.
  const admin = await dataPlaneAdmin(ctx.tenant.dataPlane);
  const { data } = await admin.from("customer_consent_state").select("customer_id, granted")
    .eq("tenant_id", ctx.tenant.id).eq("channel", "whatsapp").eq("purpose", "transactional")
    .in("customer_id", [...new Set(candidates.map((o) => o.customer_id!))]).returns<{ customer_id: string; granted: boolean }[]>();
  const ok = new Set((data ?? []).filter((r) => r.granted).map((r) => r.customer_id));
  const base = (process.env.APP_URL ?? "").replace(/\/$/, "");
  for (const o of candidates) {
    if (!ok.has(o.customer_id!)) continue;
    const w = WA_EVENT[o.status];
    const link = o.source === "qr" && base ? `${base}/order/${slug}/o/${o.id}?k=${encodeURIComponent(o.idempotency_key)}` : null;
    const text = renderMessage(messageFor(w.event, settings.messages), { name: o.customer_name, order: o.order_number, business: ctx.tenant.displayName, link });
    const href = waMeLink(o.customer_phone!, text);
    if (href) out.set(o.id, { href, label: w.label });
  }
  return out;
}
