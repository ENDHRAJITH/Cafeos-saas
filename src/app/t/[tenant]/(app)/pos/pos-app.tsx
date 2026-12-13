"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { AlertCircle, Banknote, CheckCircle2, CreditCard, Gift, Plus, Printer, Search, Smartphone, Tag, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FoodTypeMark } from "@/components/food-type-mark";
import { ItemSheet, Sheet, Stepper } from "@/components/ordering/item-sheet";
import { formatMoney, parseMajorToMinor } from "@/domain/money";
import { priceCart, type CartLineInput, type CartSettings } from "@/domain/ordering/cart";
import type { MenuCategory, MenuProduct } from "@/domain/ordering/menu";
import { cashChange, checkTender, remaining, type TenderMethod } from "@/domain/payments/tender";
import { cn } from "@/lib/utils";
import { createPosOrder, quotePosBill, type PosQuote, type PosResult } from "./actions";
import { maxRedeemablePoints, offerSummary, pointsEarned, pointsValue } from "@/domain/promotions/promotions";
import { normalisePhone } from "@/lib/validation/ordering";

type Line = CartLineInput & { uid: string };
type OrderType = "dine_in" | "takeaway" | "counter";
type Props = {
  slug: string; branchId: string; branchName: string; currency: string; settings: CartSettings;
  categories: MenuCategory[]; tables: { id: string; label: string; status: string }[];
  canPay: boolean; canCreate: boolean;
};
type PayRow = { uid: string; method: TenderMethod; amount: string };

const newKey = () => `pos_${crypto.randomUUID().replace(/-/g, "")}`;
const sameChoice = (a: CartLineInput, b: CartLineInput) =>
  a.productId === b.productId && a.variantId === b.variantId && (a.notes ?? "") === (b.notes ?? "")
  && a.addonIds.length === b.addonIds.length && a.addonIds.every((id) => b.addonIds.includes(id));
const METHOD = { cash: { label: "Cash", icon: Banknote }, upi: { label: "UPI", icon: Smartphone }, card: { label: "Card", icon: CreditCard } } as const;
const minorToInput = (m: number) => (m / 100).toFixed(2);

/** Counter billing: pick items, choose dine-in / takeaway, then charge or send to the kitchen to pay later. */
export function PosApp(props: Props) {
  const { slug, branchId, categories, settings, currency } = props;
  const money = (m: number) => formatMoney(m, currency);
  const products = useMemo(() => new Map(categories.flatMap((c) => c.products.map((p) => [p.id, p] as const))), [categories]);

  const [lines, setLines] = useState<Line[]>([]);
  const [orderType, setOrderType] = useState<OrderType>("takeaway");
  const [tableId, setTableId] = useState<string>("");
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [waConsent, setWaConsent] = useState(false);
  const [notes, setNotes] = useState("");
  const [key, setKey] = useState(newKey);
  const [category, setCategory] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [sheet, setSheet] = useState<{ kind: "item"; product: MenuProduct } | { kind: "pay" } | null>(null);
  const [result, setResult] = useState<PosResult | null>(null);
  const [done, setDone] = useState<{ orderId: string; orderNumber: number; paid: boolean; change: number | null } | null>(null);
  const [pending, start] = useTransition();

  const [codeInput, setCodeInput] = useState("");
  const [appliedCode, setAppliedCode] = useState("");
  const [usePoints, setUsePoints] = useState(false);
  const [quote, setQuote] = useState<{ key: string; data: PosQuote } | null>(null);

  const base = useMemo(() => (lines.length ? priceCart(products, lines, settings) : null), [lines, products, settings]);
  // Offer / coupon and the customer's points come from the server for this bill and mobile number.
  const phoneNorm = normalisePhone(customerPhone);
  const phoneOk = phoneNorm && phoneNorm !== "invalid" ? phoneNorm : "";
  const quoteKey = base?.ok ? `${lines.map((l) => `${l.productId}:${l.variantId}:${l.addonIds.join(",")}:${l.quantity}`).join("|")}#${base.pricing.subtotal}#${appliedCode}#${phoneOk}` : "";
  useEffect(() => {
    if (!quoteKey) return;
    let live = true;
    const t = setTimeout(async () => {
      const data = await quotePosBill(slug, {
        branchId, couponCode: appliedCode, customerPhone: phoneOk,
        lines: lines.map((l) => ({ productId: l.productId, variantId: l.variantId, addonIds: l.addonIds, quantity: l.quantity, notes: l.notes })),
      }).catch((): PosQuote => ({ ok: false, message: "Couldn't check offers right now." }));
      if (live) setQuote({ key: quoteKey, data });
    }, 350);
    return () => { live = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- quoteKey captures the bill, code and phone
  }, [quoteKey]);
  const q = quote && quote.key === quoteKey && quote.data.ok ? quote.data.quote : null;
  const quoting = Boolean(quoteKey) && quote?.key !== quoteKey;
  const couponDiscount = q?.coupon?.discountMinor ?? 0;
  const maxPoints = q?.customer && q.loyalty && base?.ok
    ? maxRedeemablePoints(q.loyalty, q.customer.pointsBalance, base.pricing.subtotal, couponDiscount) : 0;
  const redeemPoints = usePoints ? maxPoints : 0;
  const loyaltyDiscount = q?.loyalty ? pointsValue(q.loyalty, redeemPoints) : 0;
  const priced = lines.length ? priceCart(products, lines, settings, { couponDiscount, loyaltyDiscount }) : null;
  const total = priced?.ok ? priced.pricing.total : 0;

  function edit(update: (cur: Line[]) => Line[]) {
    setLines(update);
    setKey(newKey());      // a changed bill is a new attempt
    setResult(null);
    setDone(null);
  }
  function add(line: CartLineInput) {
    edit((cur) => {
      const i = cur.findIndex((l) => sameChoice(l, line));
      if (i === -1) return [...cur, { ...line, uid: crypto.randomUUID() }];
      return cur.map((l, j) => (j === i ? { ...l, quantity: Math.min(50, l.quantity + line.quantity) } : l));
    });
  }
  function tap(p: MenuProduct) {
    if (p.unavailable) return;
    if (p.variants.length > 0 || p.addonGroups.length > 0) setSheet({ kind: "item", product: p });
    else add({ productId: p.id, variantId: null, addonIds: [], quantity: 1, notes: null });
  }
  function setQty(uid: string, qty: number) {
    edit((cur) => (qty <= 0 ? cur.filter((l) => l.uid !== uid) : cur.map((l) => (l.uid === uid ? { ...l, quantity: Math.min(50, qty) } : l))));
  }
  function reset() {
    setLines([]); setCustomerName(""); setCustomerPhone(""); setWaConsent(false); setNotes(""); setCodeInput(""); setAppliedCode(""); setUsePoints(false); setTableId(""); setKey(newKey()); setResult(null);
  }

  function submit(payments: { method: TenderMethod; amountMinor: number }[], change: number | null) {
    start(async () => {
      const r = await createPosOrder(slug, {
        branchId, idempotencyKey: key, expectedTotal: total, orderType, tableId: orderType === "dine_in" && tableId ? tableId : null,
        lines: lines.map((l) => ({ productId: l.productId, variantId: l.variantId, addonIds: l.addonIds, quantity: l.quantity, notes: l.notes })), customerName, customerPhone, notes, payments,
        whatsappConsent: waConsent && customerPhone.trim() !== "",
        couponCode: appliedCode, redeemPoints,
      });
      setResult(r);
      if (r.ok) {
        setSheet(null);
        reset();
        setDone({ orderId: r.orderId, orderNumber: r.orderNumber, paid: r.paid, change });
      } else if (!r.retryable) {
        setKey(newKey());
        if (r.newTotal !== undefined || r.problems) setSheet(null);
      }
    });
  }

  const needle = query.trim().toLowerCase();
  const shown = categories
    .filter((c) => category === "all" || c.id === category)
    .flatMap((c) => c.products)
    .filter((p) => !needle || p.name.toLowerCase().includes(needle));
  const problemFor = (productId: string) => (result && !result.ok ? result.problems?.find((x) => x.productId === productId)?.message : undefined);

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
      {/* ---------------- menu ---------------- */}
      <section aria-label="Menu" className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative min-w-48 flex-1">
            <span className="sr-only">Search items</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-300" aria-hidden />
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search items"
              className="h-10 w-full rounded-lg border border-ink-100 bg-surface pl-9 pr-3 text-sm outline-none focus:border-brand-600" />
          </label>
          <span className="text-sm text-ink-500">{props.branchName}</span>
        </div>
        <nav aria-label="Categories" className="flex gap-2 overflow-x-auto pb-1">
          {[{ id: "all", name: "All" }, ...categories].map((c) => (
            <button key={c.id} type="button" aria-pressed={category === c.id} onClick={() => setCategory(c.id)}
              className={cn("shrink-0 rounded-full px-3 py-1.5 text-sm", category === c.id ? "bg-primary text-white" : "bg-cream-100 text-brand-800")}>
              {c.name}
            </button>
          ))}
        </nav>
        {shown.length === 0 ? (
          <p className="rounded-card bg-surface p-6 text-center text-sm text-ink-500 shadow-card">No items match.</p>
        ) : (
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
            {shown.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => tap(p)} disabled={!!p.unavailable}
                  className="flex h-full min-h-20 w-full flex-col justify-between rounded-lg border border-ink-100 bg-surface p-3 text-left shadow-sm hover:border-brand-600 disabled:cursor-not-allowed disabled:opacity-50">
                  <span className="flex items-start gap-1.5 text-sm font-medium leading-snug"><FoodTypeMark type={p.foodType} />{p.name}</span>
                  <span className="mt-1 text-xs text-ink-500">
                    {p.unavailable === "sold_out" ? "Sold out" : p.unavailable === "not_now" ? "Not available now"
                      : `${p.variants.length > 0 ? "from " : ""}${money(p.price)}${p.addonGroups.length > 0 ? " · options" : ""}`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ---------------- bill ---------------- */}
      <aside aria-label="Current bill" className="flex flex-col rounded-card bg-surface shadow-card lg:sticky lg:top-4 lg:max-h-[calc(100vh-6rem)]">
        <div className="border-b border-ink-100 p-3">
          <div className="grid grid-cols-3 gap-1 rounded-lg bg-ink-50 p-1 text-sm" role="radiogroup" aria-label="Order type">
            {(["dine_in", "takeaway", "counter"] as const).map((t) => (
              <button key={t} type="button" role="radio" aria-checked={orderType === t} onClick={() => setOrderType(t)}
                className={cn("rounded-md py-1.5", orderType === t ? "bg-surface font-medium shadow-sm" : "text-ink-500")}>
                {t === "dine_in" ? "Dine-in" : t === "takeaway" ? "Takeaway" : "Counter"}
              </button>
            ))}
          </div>
          {orderType === "dine_in" && (
            <label className="mt-2 flex items-center gap-2 text-sm">
              <span className="shrink-0 text-ink-500">Table</span>
              <select value={tableId} onChange={(e) => setTableId(e.target.value)} aria-label="Table"
                className="h-9 flex-1 rounded-md border border-ink-100 bg-surface px-2">
                <option value="">No table</option>
                {props.tables.map((t) => <option key={t.id} value={t.id}>{t.label}{t.status === "occupied" ? " · occupied" : ""}</option>)}
              </select>
            </label>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-3">
          {done && (
            <div role="status" className="mb-3 rounded-lg bg-brand-50 p-3 text-sm text-brand-800">
              <p className="flex items-center gap-2 font-semibold"><CheckCircle2 className="size-4" aria-hidden />
                Bill #{done.orderNumber} saved · {done.paid ? "Paid" : "Pay later"}</p>
              {done.change !== null && done.change > 0 && <p className="mt-1 text-base font-semibold">Give change: {money(done.change)}</p>}
              <p className="mt-1">Sent to the kitchen.</p>
              <Link href={`/t/${slug}/orders/${done.orderId}/receipt`} target="_blank" className="mt-2 inline-flex items-center gap-1 font-medium underline">
                <Printer className="size-4" aria-hidden /> Print receipt
              </Link>
            </div>
          )}
          {lines.length === 0 ? (
            <p className="py-8 text-center text-sm text-ink-500">Tap items to add them to the bill.</p>
          ) : (
            <ul className="divide-y divide-ink-100">
              {lines.map((l) => {
                const p = products.get(l.productId);
                if (!p) return null;
                const v = p.variants.find((x) => x.id === l.variantId);
                const extras = p.addonGroups.flatMap((g) => g.addons).filter((a) => l.addonIds.includes(a.id));
                const unit = (v?.price ?? p.price) + extras.reduce((s, a) => s + a.price, 0);
                const problem = problemFor(l.productId);
                return (
                  <li key={l.uid} className="flex items-start gap-2 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">{p.name}{v ? ` · ${v.name}` : ""}</p>
                      {extras.length > 0 && <p className="text-xs text-ink-500">{extras.map((a) => a.name).join(", ")}</p>}
                      {l.notes && <p className="text-xs italic text-ink-500">“{l.notes}”</p>}
                      {problem && <p className="text-xs text-danger-600">{problem}</p>}
                      <p className="text-xs text-ink-500">{money(unit)} each</p>
                    </div>
                    <Stepper value={l.quantity} onChange={(n) => setQty(l.uid, n)} label={`Quantity of ${p.name}`} />
                    <button type="button" onClick={() => setQty(l.uid, 0)} aria-label={`Remove ${p.name}`} className="grid size-9 place-items-center text-ink-500 hover:text-danger-600">
                      <Trash2 className="size-4" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {lines.length > 0 && (
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer text-brand-700">Customer, points, coupon and note</summary>
              <div className="mt-2 space-y-2">
                <input value={customerName} onChange={(e) => setCustomerName(e.target.value)} maxLength={60} placeholder="Customer name" aria-label="Customer name"
                  className="h-9 w-full rounded-md border border-ink-100 px-2" />
                <input value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} maxLength={20} inputMode="tel" placeholder="Mobile number" aria-label="Mobile number"
                  className="h-9 w-full rounded-md border border-ink-100 px-2" />
                {q?.customer && (
                  <div className="rounded-md bg-cream-100 p-2 text-xs text-ink-700" aria-label="Customer">
                    <p className="font-medium text-ink-900">{q.customer.name ?? "Customer"} · {q.customer.totalOrders} visit{q.customer.totalOrders === 1 ? "" : "s"} · {money(q.customer.totalSpentMinor)} spent</p>
                    {q.loyalty && <p className="mt-0.5 flex items-center gap-1"><Gift className="size-3.5" aria-hidden />{q.customer.pointsBalance} points</p>}
                    {q.loyalty && maxPoints > 0 && (
                      <label className="mt-1 flex items-center gap-2">
                        <input type="checkbox" checked={usePoints} onChange={(e) => setUsePoints(e.target.checked)} />
                        Use {maxPoints} points (− {money(pointsValue(q.loyalty, maxPoints))})
                      </label>
                    )}
                    {q.loyalty && maxPoints === 0 && q.customer.pointsBalance > 0 && (
                      <p className="mt-0.5 text-ink-500">Needs at least {q.loyalty.minRedeemPoints} points to use.</p>
                    )}
                  </div>
                )}
                {phoneOk && !q?.customer && !quoting && <p className="text-xs text-ink-500">New customer: will be saved with this bill.</p>}
                {customerPhone.trim() !== "" && (
                  <label className="flex items-start gap-2 text-xs text-ink-700">
                    <input type="checkbox" checked={waConsent} onChange={(e) => setWaConsent(e.target.checked)} className="mt-0.5" />
                    <span>Customer agreed to get WhatsApp updates about this order (ask them first)</span>
                  </label>
                )}
                <div className="flex gap-2">
                  <input value={codeInput} onChange={(e) => setCodeInput(e.target.value.toUpperCase())} maxLength={32} placeholder="Coupon code" aria-label="Coupon code"
                    className="h-9 min-w-0 flex-1 rounded-md border border-ink-100 px-2 uppercase" />
                  {appliedCode && appliedCode === codeInput.trim()
                    ? <Button size="sm" variant="secondary" onClick={() => { setAppliedCode(""); setCodeInput(""); }}>Remove</Button>
                    : <Button size="sm" variant="secondary" disabled={codeInput.trim().length < 3} onClick={() => setAppliedCode(codeInput.trim())}>Apply</Button>}
                </div>
                {appliedCode && quote?.key === quoteKey && (
                  <p role="status" className={quote.data.ok && !quote.data.codeMessage ? "text-xs text-brand-700" : "text-xs text-danger-600"}>
                    {!quote.data.ok ? quote.data.message : quote.data.codeMessage ?? `Code ${appliedCode} applied.`}
                  </p>
                )}
                <textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} rows={2} placeholder="Note for the kitchen" aria-label="Note for the kitchen"
                  className="w-full rounded-md border border-ink-100 px-2 py-1" />
              </div>
            </details>
          )}
        </div>

        <div className="space-y-2 border-t border-ink-100 p-3">
          {q && q.offers.length > 0 && !q.coupon && (
            <p className="flex items-start gap-1 text-xs text-ink-500"><Tag className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              Offers: {q.offers.map((o) => `${o.name} (${offerSummary(o, currency)}${o.needsPhone ? ", needs mobile" : ""})`).join(" · ")}</p>
          )}
          {priced?.ok && q?.customer && q.loyalty && (
            <p className="text-xs text-brand-700">Earns about {pointsEarned(q.loyalty, total)} points when paid and completed.</p>
          )}
          {priced?.ok && (
            <dl className="space-y-0.5 text-sm">
              <div className="flex justify-between"><dt className="text-ink-500">Subtotal</dt><dd>{money(priced.pricing.subtotal)}</dd></div>
              {couponDiscount > 0 && q?.coupon && (
                <div className="flex justify-between text-brand-700"><dt>{q.coupon.auto ? `Offer: ${q.coupon.name}` : `Code ${q.coupon.code}`}</dt><dd>− {money(couponDiscount)}</dd></div>
              )}
              {loyaltyDiscount > 0 && (
                <div className="flex justify-between text-brand-700"><dt>{redeemPoints} points</dt><dd>− {money(loyaltyDiscount)}</dd></div>
              )}
              {priced.pricing.tax > 0 && <div className="flex justify-between"><dt className="text-ink-500">{priced.pricing.taxInclusive ? "Tax (included)" : "Tax"}</dt><dd>{money(priced.pricing.tax)}</dd></div>}
              {priced.pricing.serviceCharge > 0 && <div className="flex justify-between"><dt className="text-ink-500">Service charge</dt><dd>{money(priced.pricing.serviceCharge)}</dd></div>}
              {priced.pricing.roundOff !== 0 && <div className="flex justify-between"><dt className="text-ink-500">Round off</dt><dd>{money(priced.pricing.roundOff)}</dd></div>}
              <div className="flex justify-between text-lg font-semibold"><dt>Total</dt><dd>{money(total)}</dd></div>
            </dl>
          )}
          {priced && !priced.ok && <p className="text-sm text-danger-600">{priced.problems[0]?.message}</p>}
          {result && !result.ok && !sheet && (
            <p role="alert" className="flex gap-2 rounded-lg bg-danger-50 p-2 text-sm text-danger-700"><AlertCircle className="size-4 shrink-0" />{result.message}</p>
          )}
          <div className="grid grid-cols-2 gap-2">
            <Button variant="secondary" disabled={!priced?.ok || pending || quoting || !props.canCreate} onClick={() => submit([], null)}>
              Kitchen · pay later
            </Button>
            <Button disabled={!priced?.ok || pending || quoting || !props.canPay} onClick={() => { setResult(null); setSheet({ kind: "pay" }); }}>
              Charge {priced?.ok ? money(total) : ""}
            </Button>
          </div>
          {lines.length > 0 && (
            <button type="button" onClick={reset} className="w-full text-center text-xs text-ink-500 hover:text-danger-600">Clear bill</button>
          )}
        </div>
      </aside>

      {sheet?.kind === "item" && (
        <ItemSheet product={sheet.product} money={money} onClose={() => setSheet(null)} onAdd={(l) => { add(l); setSheet(null); }} />
      )}
      {sheet?.kind === "pay" && priced?.ok && (
        <PaySheet total={total} money={money} pending={pending} error={result && !result.ok ? result.message : null}
          onClose={() => setSheet(null)} onPay={submit} />
      )}
    </div>
  );
}

function PaySheet({ total, money, pending, error, onClose, onPay }: {
  total: number; money: (m: number) => string; pending: boolean; error: string | null;
  onClose: () => void; onPay: (p: { method: TenderMethod; amountMinor: number }[], change: number | null) => void;
}) {
  const [rows, setRows] = useState<PayRow[]>([{ uid: "r0", method: "cash", amount: minorToInput(total) }]);
  const [handed, setHanded] = useState("");
  const parsed = rows.map((r) => ({ method: r.method, amountMinor: parseMajorToMinor(r.amount) ?? NaN }));
  const check = checkTender(total, parsed);
  const left = remaining(total, parsed);
  const cashDue = parsed.filter((p) => p.method === "cash").reduce((s, p) => s + (Number.isFinite(p.amountMinor) ? p.amountMinor : 0), 0);
  const handedMinor = handed.trim() === "" ? null : parseMajorToMinor(handed);
  const change = cashDue > 0 && handedMinor !== null ? cashChange(cashDue, handedMinor) : null;
  const tooLittle = cashDue > 0 && handedMinor !== null && change === null;

  const setRow = (uid: string, patch: Partial<PayRow>) => setRows((cur) => cur.map((r) => (r.uid === uid ? { ...r, ...patch } : r)));
  const single = (method: TenderMethod) => { setRows([{ uid: "r0", method, amount: minorToInput(total) }]); setHanded(""); };

  return (
    <Sheet title={`Charge ${money(total)}`} onClose={onClose} footer={
      <div className="space-y-2">
        {error && <p role="alert" className="text-sm text-danger-700">{error}</p>}
        {!check.ok && <p className="text-sm text-ink-500">{check.message}{left > 0 ? ` ${money(left)} left.` : ""}</p>}
        <Button size="lg" className="w-full" disabled={!check.ok || pending || tooLittle}
          onClick={() => onPay(parsed, change)}>{pending ? "Saving…" : `Complete ${money(total)}`}</Button>
      </div>
    }>
      <div className="grid grid-cols-3 gap-2">
        {(Object.keys(METHOD) as TenderMethod[]).map((m) => {
          const { label, icon: Icon } = METHOD[m];
          const active = rows.length === 1 && rows[0].method === m;
          return (
            <button key={m} type="button" onClick={() => single(m)} aria-pressed={active}
              className={cn("flex flex-col items-center gap-1 rounded-lg border p-3 text-sm font-medium",
                active ? "border-brand-600 bg-brand-50 text-brand-800" : "border-ink-100")}>
              <Icon className="size-5" aria-hidden />{label}
            </button>
          );
        })}
      </div>

      <fieldset className="mt-4 space-y-2">
        <legend className="mb-1 text-sm font-semibold">Payments</legend>
        {rows.map((r, i) => (
          <div key={r.uid} className="flex items-center gap-2">
            <select value={r.method} onChange={(e) => setRow(r.uid, { method: e.target.value as TenderMethod })} aria-label={`Method ${i + 1}`}
              className="h-10 rounded-md border border-ink-100 bg-surface px-2 text-sm">
              {(Object.keys(METHOD) as TenderMethod[]).map((m) => <option key={m} value={m}>{METHOD[m].label}</option>)}
            </select>
            <input value={r.amount} onChange={(e) => setRow(r.uid, { amount: e.target.value })} inputMode="decimal" aria-label={`Amount ${i + 1}`}
              className="h-10 flex-1 rounded-md border border-ink-100 px-2 text-right text-sm" />
            {rows.length > 1 && (
              <button type="button" onClick={() => setRows((cur) => cur.filter((x) => x.uid !== r.uid))} aria-label={`Remove payment ${i + 1}`}
                className="grid size-9 place-items-center text-ink-500"><X className="size-4" /></button>
            )}
          </div>
        ))}
        {rows.length < 4 && (
          <button type="button" className="flex items-center gap-1 text-sm text-brand-700"
            onClick={() => setRows((cur) => [...cur, { uid: `r${Date.now()}`, method: cur.some((x) => x.method === "cash") ? "upi" : "cash", amount: left > 0 ? minorToInput(left) : "" }])}>
            <Plus className="size-4" /> Split payment
          </button>
        )}
      </fieldset>

      {cashDue > 0 && (
        <div className="mt-4 rounded-lg bg-cream-100 p-3 text-sm">
          <label htmlFor="handed" className="font-medium">Cash received from customer</label>
          <input id="handed" value={handed} onChange={(e) => setHanded(e.target.value)} inputMode="decimal" placeholder={minorToInput(cashDue)}
            className="mt-1 h-10 w-full rounded-md border border-ink-100 bg-surface px-2 text-right" />
          {change !== null && <p className="mt-2 text-base font-semibold">Change: {money(change)}</p>}
          {tooLittle && <p className="mt-2 text-danger-700">That&apos;s less than the cash due ({money(cashDue)}).</p>}
        </div>
      )}
      <p className="mt-4 text-xs text-ink-500">Only record UPI or card after you see the money arrive. A bill is saved as paid immediately.</p>
    </Sheet>
  );
}
