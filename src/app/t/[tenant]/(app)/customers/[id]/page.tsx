import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Phone } from "lucide-react";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { StatCard } from "@/components/ui/stat-card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { FormShell, TextField, TextareaField } from "@/components/form-kit";
import { requireStaff } from "@/lib/auth/tenant";
import { formatMoney } from "@/domain/money";
import { pointsValue } from "@/domain/promotions/promotions";
import { ORDER_STATUS_LABEL, type OrderStatus } from "@/domain/orders/state-machine";
import { formatDateTime } from "@/lib/utils";
import { addCustomerNote, adjustPoints } from "./actions";

export default function CustomerPage({ params }: PageProps<"/t/[tenant]/customers/[id]">) {
  return (
    <div className="max-w-6xl space-y-6">
      <Suspense fallback={<PageSkeleton />}><Customer params={params} /></Suspense>
    </div>
  );
}

type Order = {
  id: string; order_number: number; business_date: string; source: string; status: OrderStatus; payment_status: string;
  total_minor: number; discount_minor: number; loyalty_points_redeemed: number; placed_at: string;
  branches: { name: string } | null; coupons: { name: string; code: string; auto_apply: boolean } | null;
};
type Txn = { id: string; kind: string; points: number; balance_after: number; note: string | null; order_id: string | null; created_at: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TXN_LABEL: Record<string, string> = {
  earn: "Earned", redeem: "Used on bill", adjust: "Manual change", reversal: "Reversed", expire: "Expired", referral: "Referral", birthday: "Birthday",
};
const statusTone = (s: OrderStatus): BadgeTone => (s === "completed" ? "success" : s === "cancelled" || s === "refunded" ? "danger" : "warning");

async function Customer({ params }: { params: PageProps<"/t/[tenant]/customers/[id]">["params"] }) {
  const { tenant: slug, id } = await params;
  if (!UUID.test(id)) notFound();
  const ctx = await requireStaff(slug, "customers.view");
  const t = ctx.tenant.id;

  const { data: c, error } = await ctx.db.from("customers")
    .select("id, name, phone, email, total_orders, total_spent_minor, first_order_at, last_order_at, created_at")
    .eq("tenant_id", t).eq("id", id).is("deleted_at", null).maybeSingle();
  if (error) return <Alert tone="danger">This customer could not be loaded.</Alert>;
  if (!c) notFound();

  const canOrders = ctx.can("orders.view");
  const [acct, settings, orders, consents, notes] = await Promise.all([
    ctx.db.from("loyalty_accounts").select("id, points_balance, lifetime_points").eq("tenant_id", t).eq("customer_id", id).maybeSingle(),
    ctx.db.from("loyalty_settings").select("is_enabled, point_value_minor").eq("tenant_id", t).maybeSingle(),
    canOrders
      ? ctx.db.from("orders").select(`id, order_number, business_date, source, status, payment_status, total_minor, discount_minor,
          loyalty_points_redeemed, placed_at, branches ( name ), coupons ( name, code, auto_apply )`)
        .eq("tenant_id", t).eq("customer_id", id).order("placed_at", { ascending: false }).limit(100).returns<Order[]>()
      : Promise.resolve({ data: [] as Order[], error: null }),
    ctx.db.from("customer_consent_state").select("channel, purpose, granted, captured_at").eq("tenant_id", t).eq("customer_id", id),
    ctx.db.from("customer_notes").select("id, body, created_at").eq("tenant_id", t).eq("customer_id", id).order("created_at", { ascending: false }).limit(50),
  ]);
  const txns = acct.data
    ? await ctx.db.from("loyalty_transactions").select("id, kind, points, balance_after, note, order_id, created_at")
      .eq("tenant_id", t).eq("account_id", acct.data.id).order("created_at", { ascending: false }).limit(100).returns<Txn[]>()
    : { data: [] as Txn[] };

  const balance = acct.data?.points_balance ?? 0;
  const pointValue = settings.data?.point_value_minor ?? 0;
  const rows = orders.data ?? [];
  const avg = c.total_orders > 0 ? Math.round(c.total_spent_minor / c.total_orders) : 0;
  const offersUsed = rows.filter((o) => o.coupons && o.status !== "cancelled" && o.status !== "refunded");
  const wa = (consents.data ?? []).find((x) => x.channel === "whatsapp" && x.purpose === "transactional");
  const orderNo = new Map(rows.map((o) => [o.id, o.order_number]));

  return (
    <>
      <div className="space-y-2">
        <Link href={`/t/${slug}/customers`} className="inline-flex items-center gap-1 text-sm text-ink-500 hover:underline"><ArrowLeft className="size-4" />Customers</Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold text-ink-900">{c.name || "No name"}</h1>
          {c.total_orders >= 5 ? <Badge tone="success">Regular</Badge> : c.total_orders === 0 ? <Badge>No completed orders yet</Badge> : null}
        </div>
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink-500">
          {c.phone && <a href={`tel:${c.phone}`} className="inline-flex items-center gap-1 hover:underline"><Phone className="size-3.5" />{c.phone}</a>}
          {c.email && <span>{c.email}</span>}
          <span>Customer since {formatDateTime(c.first_order_at ?? c.created_at)}</span>
          <span>WhatsApp updates: {wa ? (wa.granted ? "allowed" : "declined") : "not asked"}</span>
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Points balance" value={String(balance)}
          hint={settings.data?.is_enabled ? `Worth ${formatMoney(pointsValue({ pointValueMinor: pointValue }, balance))}` : "Loyalty is switched off"} />
        <StatCard label="Visits" value={String(c.total_orders)} hint={c.last_order_at ? `Last: ${formatDateTime(c.last_order_at)}` : undefined} />
        <StatCard label="Total spent" value={formatMoney(c.total_spent_minor)} />
        <StatCard label="Average bill" value={avg ? formatMoney(avg) : "—"} hint={acct.data ? `${acct.data.lifetime_points} points earned in total` : undefined} />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardHeader><CardTitle>Orders</CardTitle></CardHeader>
            {!canOrders ? <CardContent className="text-sm text-ink-500">Your role can&apos;t see orders.</CardContent>
              : rows.length === 0 ? <CardContent className="text-sm text-ink-500">No orders in branches you can see.</CardContent> : (
              <Table>
                <THead><TR><TH>Order</TH><TH>Status</TH><TH>Offer / points</TH><TH className="text-right">Total</TH></TR></THead>
                <TBody>
                  {rows.map((o) => (
                    <TR key={o.id}>
                      <TD>
                        <Link href={`/t/${slug}/orders/${o.id}/receipt`} className="font-medium text-ink-900 hover:underline">#{o.order_number}</Link>
                        <div className="text-xs text-ink-500">{formatDateTime(o.placed_at)} · {o.source.toUpperCase()}{o.branches ? ` · ${o.branches.name}` : ""}</div>
                      </TD>
                      <TD><Badge tone={statusTone(o.status)}>{ORDER_STATUS_LABEL[o.status]}</Badge>
                        <div className="mt-0.5 text-xs text-ink-500">{o.payment_status}</div></TD>
                      <TD className="text-xs">
                        {o.coupons && <div>{o.coupons.auto_apply ? o.coupons.name : o.coupons.code}</div>}
                        {o.loyalty_points_redeemed > 0 && <div>{o.loyalty_points_redeemed} points used</div>}
                        {o.discount_minor > 0 && <div className="text-emerald-700">−{formatMoney(o.discount_minor)}</div>}
                        {!o.coupons && !o.loyalty_points_redeemed && "—"}
                      </TD>
                      <TD className="text-right tabular-nums">{formatMoney(o.total_minor)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </Card>

          <Card>
            <CardHeader><CardTitle>Points history</CardTitle></CardHeader>
            {(txns.data ?? []).length === 0 ? <CardContent className="text-sm text-ink-500">No points yet. Points are added when a paid order is completed.</CardContent> : (
              <Table>
                <THead><TR><TH>When</TH><TH>What</TH><TH className="text-right">Points</TH><TH className="text-right">Balance</TH></TR></THead>
                <TBody>
                  {(txns.data ?? []).map((x) => (
                    <TR key={x.id}>
                      <TD className="text-ink-500">{formatDateTime(x.created_at)}</TD>
                      <TD>{TXN_LABEL[x.kind] ?? x.kind}
                        {x.order_id && !x.note && orderNo.has(x.order_id) && <span className="text-ink-500"> · order #{orderNo.get(x.order_id)}</span>}
                        {x.note && <div className="text-xs text-ink-500">{x.note}</div>}</TD>
                      <TD className={`text-right tabular-nums ${x.points > 0 ? "text-emerald-700" : "text-red-700"}`}>{x.points > 0 ? `+${x.points}` : x.points}</TD>
                      <TD className="text-right tabular-nums">{x.balance_after}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          {ctx.can("loyalty.manage") && (
            <Card>
              <CardHeader><CardTitle>Add or remove points</CardTitle></CardHeader>
              <CardContent>
                <FormShell action={adjustPoints.bind(null, slug, id)} submitLabel="Save points" className="space-y-3">
                  <TextField name="points" label="Points" inputMode="numeric" placeholder="50 or -20" hint="Use a minus sign to remove points." />
                  <TextField name="note" label="Reason" maxLength={200} placeholder="Birthday treat, complaint goodwill…" />
                </FormShell>
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader><CardTitle>Offers used</CardTitle></CardHeader>
            <CardContent className="space-y-1 text-sm">
              {offersUsed.length === 0 ? <p className="text-ink-500">None yet.</p> : offersUsed.map((o) => (
                <p key={o.id}>{o.coupons!.auto_apply ? o.coupons!.name : o.coupons!.code} <span className="text-ink-500">· #{o.order_number}, {formatDateTime(o.placed_at)}</span></p>
              ))}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Notes</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              {ctx.can("customers.manage") && (
                <FormShell action={addCustomerNote.bind(null, slug, id)} submitLabel="Add note" className="space-y-2">
                  <TextareaField name="body" label="New note" rows={2} />
                </FormShell>
              )}
              {(notes.data ?? []).length === 0 ? <p className="text-sm text-ink-500">No notes.</p> : (notes.data ?? []).map((n) => (
                <div key={n.id} className="rounded-md bg-ink-50 p-2 text-sm">
                  <p className="whitespace-pre-wrap text-ink-800">{n.body}</p>
                  <p className="mt-1 text-xs text-ink-500">{formatDateTime(n.created_at)}</p>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}
