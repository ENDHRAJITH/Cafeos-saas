"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Clock, Search, ShoppingBag, Star, Tag, Trash2, UtensilsCrossed } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FoodTypeMark } from "@/components/food-type-mark";
import { formatMoney } from "@/domain/money";
import { priceCart, type CartLineInput, type CartSettings } from "@/domain/ordering/cart";
import type { MenuProduct } from "@/domain/ordering/menu";
import { cn } from "@/lib/utils";
import { CONSENT_WORDING, normalisePhone } from "@/lib/validation/ordering";
import { placeQrOrder, quoteQrCheckout, type CheckoutResult, type QuoteResult } from "./actions";
import { offerSummary } from "@/domain/promotions/promotions";
import { ItemSheet, Sheet, Stepper } from "@/components/ordering/item-sheet";
import { ThemeToggle } from "@/components/theme-toggle";
import { brandStyle } from "@/lib/branding";

export type ClientProduct = MenuProduct & { imageUrl: string | null };
export type ClientCategory = { id: string; name: string; description: string | null; imageUrl: string | null; products: ClientProduct[] };

type Line = CartLineInput & { uid: string };
type Stored = { lines: Line[]; pendingKey: string | null };
type Recent = { url: string; at: number }[];
const EMPTY_CART: Stored = { lines: [], pendingKey: null };
const NO_ORDERS: Recent = [];
const STORE_EVENT = "cafeos-storage";

function subscribe(cb: () => void) {
  window.addEventListener("storage", cb);
  window.addEventListener(STORE_EVENT, cb);
  return () => { window.removeEventListener("storage", cb); window.removeEventListener(STORE_EVENT, cb); };
}
function parse<T>(raw: string | null, fallback: T): T {
  try { return raw ? (JSON.parse(raw) as T) : fallback; } catch { return fallback; }
}

/** JSON value in localStorage, shared across tabs; null on the server render. */
function useStored<T>(key: string, fallback: T): [T, (update: (cur: T) => T | null) => void] {
  const raw = useSyncExternalStore(subscribe, () => localStorage.getItem(key), () => null);
  const value = useMemo(() => parse(raw, fallback), [raw, fallback]);
  const set = useCallback((update: (cur: T) => T | null) => {
    const next = update(parse(localStorage.getItem(key), fallback));
    if (next === null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(next));
    window.dispatchEvent(new Event(STORE_EVENT));
  }, [key, fallback]);
  return [value, set];
}
type Props = {
  slug: string; token: string; businessName: string; logoUrl: string | null; brandColor: string | null; where: string; branchName: string;
  open: boolean; acceptsOrders: boolean; upiEnabled: boolean; settings: CartSettings; currency: string; categories: ClientCategory[];
};

const sameChoice = (a: CartLineInput, b: CartLineInput) =>
  a.productId === b.productId && a.variantId === b.variantId && (a.notes ?? "") === (b.notes ?? "")
  && a.addonIds.length === b.addonIds.length && [...a.addonIds].sort().join() === [...b.addonIds].sort().join();

export function OrderApp(props: Props) {
  const { slug, token, categories, settings, currency } = props;
  const router = useRouter();
  const money = (m: number) => formatMoney(m, currency);
  const storageKey = `cafeos:cart:${slug}:${token}`;
  const ordersKey = `cafeos:orders:${slug}`;

  const products = useMemo(() => new Map(categories.flatMap((c) => c.products.map((p) => [p.id, p] as const))), [categories]);
  // Cart survives reloads on this phone (identifiers only; prices are recomputed).
  const [stored, setStored] = useStored(storageKey, EMPTY_CART);
  const [recent, setRecent] = useStored(ordersKey, NO_ORDERS);
  const lines = useMemo(() => stored.lines.filter((l) => products.has(l.productId)), [stored.lines, products]);
  const pendingKey = stored.pendingKey;
  const setLines = (update: (cur: Line[]) => Line[]) => setStored((s) => ({ lines: update(s.lines), pendingKey: null }));
  const setPendingKey = (key: string | null) => setStored((s) => ({ ...s, pendingKey: key }));
  const [sheet, setSheet] = useState<{ kind: "item"; product: ClientProduct } | { kind: "cart" } | null>(null);
  const [vegOnly, setVegOnly] = useState(false);
  const [query, setQuery] = useState("");

  const canOrder = props.open && props.acceptsOrders;
  const priced = useMemo(() => (lines.length ? priceCart(products, lines, settings) : null), [lines, products, settings]);
  const count = lines.reduce((n, l) => n + l.quantity, 0);

  function add(line: CartLineInput) {
    setLines((cur) => {
      const i = cur.findIndex((l) => sameChoice(l, line));
      if (i === -1) return [...cur, { ...line, uid: crypto.randomUUID() }];
      return cur.map((l, j) => (j === i ? { ...l, quantity: Math.min(50, l.quantity + line.quantity) } : l));
    });
  }
  function setQty(uid: string, qty: number) {
    setLines((cur) => (qty <= 0 ? cur.filter((l) => l.uid !== uid) : cur.map((l) => (l.uid === uid ? { ...l, quantity: Math.min(50, qty) } : l))));
  }

  const q = query.trim().toLowerCase();
  const visible = categories.map((c) => ({
    ...c,
    products: c.products.filter((p) => (!vegOnly || p.foodType === "veg" || p.foodType === "vegan")
      && (!q || p.name.toLowerCase().includes(q) || (p.description ?? "").toLowerCase().includes(q))),
  })).filter((c) => c.products.length > 0);
  const featured = categories.flatMap((c) => c.products).filter((p) => p.featured && (!vegOnly || p.foodType === "veg" || p.foodType === "vegan")).slice(0, 10);

  return (
    <div className="min-h-screen bg-cream-50 pb-28" style={brandStyle(props.brandColor)}>
      <header className="sticky top-0 z-20 border-b border-ink-100 bg-surface/95 backdrop-blur">
        <div className="mx-auto max-w-2xl px-4 pt-3">
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-3">
              {props.logoUrl && (
                // eslint-disable-next-line @next/next/no-img-element -- small logo from the cafe's own storage
                <img src={props.logoUrl} alt="" className="size-10 shrink-0 rounded-lg object-cover ring-1 ring-ink-100" />
              )}
              <div className="min-w-0">
                <h1 className="truncate text-lg font-semibold leading-tight">{props.businessName}</h1>
                <p className="text-sm text-ink-500">{props.where} · {props.branchName}</p>
              </div>
            </div>
            <ThemeToggle className="-mr-1.5" />
          </div>
          <div className="mt-3 flex items-center gap-2">
            <label className="relative flex-1">
              <span className="sr-only">Search the menu</span>
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-300" aria-hidden />
              <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search dishes"
                className="h-10 w-full rounded-lg border border-ink-100 bg-surface pl-9 pr-3 text-sm outline-none focus:border-brand-600" />
            </label>
            <button type="button" aria-pressed={vegOnly} onClick={() => setVegOnly((v) => !v)}
              className={cn("flex h-10 items-center gap-2 rounded-lg border px-3 text-sm font-medium",
                vegOnly ? "border-brand-600 bg-brand-50 text-brand-800" : "border-ink-100 bg-surface text-ink-700")}>
              <FoodTypeMark type="veg" /> Veg only
            </button>
          </div>
          <CategoryNav categories={visible} />
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-4">
        {!props.acceptsOrders ? (
          <Banner icon={<AlertCircle />}>Ordering from your phone is switched off right now. You can browse the menu and order with our staff.</Banner>
        ) : !props.open ? (
          <Banner icon={<Clock />}>We&apos;re closed right now. You can browse the menu, but ordering opens when we do.</Banner>
        ) : null}
        {recent.length > 0 && (
          <div className="mt-4 rounded-lg border border-brand-100 bg-brand-50 p-3 text-sm">
            <span className="font-medium text-brand-800">Your order{recent.length > 1 ? "s" : ""}: </span>
            {recent.map((o, i) => (
              <a key={o.url} href={o.url} className="mr-3 text-brand-700 underline">Track order {recent.length > 1 ? i + 1 : ""}</a>
            ))}
          </div>
        )}

        {visible.length === 0 && (
          <p className="py-16 text-center text-sm text-ink-500">{categories.length === 0 ? "The menu is being prepared. Please ask our staff." : "Nothing matches your search."}</p>
        )}

        {!q && !vegOnly && <CategoryTiles categories={visible} />}
        {!q && featured.length > 0 && (
          <section aria-label="Bestsellers" className="pt-6">
            <h2 className="flex items-center gap-1.5 text-base font-semibold"><Star className="size-4 fill-warning-500 text-warning-500" aria-hidden />Bestsellers</h2>
            <div className="-mx-4 mt-2 flex snap-x gap-3 overflow-x-auto px-4 pb-2">
              {featured.map((p) => (
                <button key={p.id} type="button" disabled={!canOrder || p.unavailable !== null}
                  onClick={() => (p.variants.length || p.addonGroups.length ? setSheet({ kind: "item", product: p }) : add({ productId: p.id, variantId: null, addonIds: [], quantity: 1 }))}
                  className="w-36 shrink-0 snap-start overflow-hidden rounded-card bg-surface text-left shadow-card disabled:opacity-60">
                  <Photo src={p.imageUrl} name={p.name} className="h-24 w-full" />
                  <span className="block p-2">
                    <span className="flex items-center gap-1 text-sm font-medium leading-tight"><FoodTypeMark type={p.foodType} /><span className="line-clamp-1">{p.name}</span></span>
                    <span className="mt-0.5 block text-xs text-ink-700">{money(p.price)}{p.unavailable ? " · Sold out" : canOrder ? " · Tap to add" : ""}</span>
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}

        {visible.map((c) => (
          <section key={c.id} id={`cat-${c.id}`} data-cat={c.id} className="scroll-mt-44 pt-6">
            {c.imageUrl ? (
              <div className="relative h-28 overflow-hidden rounded-card">
                {/* eslint-disable-next-line @next/next/no-img-element -- Cloudinary / tenant storage URLs */}
                <img src={c.imageUrl} alt="" loading="lazy" className="absolute inset-0 size-full object-cover" />
                <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent" />
                <div className="absolute inset-x-0 bottom-0 p-3 text-white">
                  <h2 className="text-lg font-semibold leading-tight">{c.name}</h2>
                  <p className="text-xs text-white/85">{c.products.length} item{c.products.length === 1 ? "" : "s"}{c.description ? ` · ${c.description}` : ""}</p>
                </div>
              </div>
            ) : (
              <>
                <h2 className="text-base font-semibold">{c.name} <span className="text-sm font-normal text-ink-500">({c.products.length})</span></h2>
                {c.description && <p className="text-sm text-ink-500">{c.description}</p>}
              </>
            )}
            <ul className="mt-2 divide-y divide-ink-100 rounded-card bg-surface shadow-card">
              {c.products.map((p) => (
                <ProductRow key={p.id} p={p} money={money} canOrder={canOrder}
                  inCart={lines.filter((l) => l.productId === p.id).reduce((n, l) => n + l.quantity, 0)}
                  onAdd={() => (p.variants.length || p.addonGroups.length
                    ? setSheet({ kind: "item", product: p })
                    : add({ productId: p.id, variantId: null, addonIds: [], quantity: 1 }))} />
              ))}
            </ul>
          </section>
        ))}
      </main>

      {count > 0 && sheet === null && (
        <div className="fixed inset-x-0 bottom-0 z-30 p-3">
          <button type="button" onClick={() => setSheet({ kind: "cart" })}
            className="mx-auto flex h-14 w-full max-w-2xl items-center justify-between rounded-xl bg-primary px-5 text-white shadow-lg">
            <span className="flex items-center gap-2 text-sm font-medium"><ShoppingBag className="size-5" aria-hidden />{count} item{count > 1 ? "s" : ""}</span>
            <span className="font-semibold">{priced?.ok ? money(priced.pricing.total) : ""} · View cart</span>
          </button>
        </div>
      )}

      {sheet?.kind === "item" && (
        <ItemSheet product={sheet.product} imageUrl={sheet.product.imageUrl} money={money} onClose={() => setSheet(null)}
          onAdd={(l) => { add(l); setSheet(null); }} />
      )}
      {sheet?.kind === "cart" && (
        <CartSheet {...props} lines={lines} products={products} money={money} canOrder={canOrder}
          pendingKey={pendingKey} setPendingKey={setPendingKey} setQty={setQty}
          onClose={() => setSheet(null)}
          onPlaced={(url) => {
            const now = Date.now();
            setRecent((cur) => [{ url, at: now }, ...cur.filter((o) => now - o.at < 12 * 3600_000)].slice(0, 5));
            setStored(() => null);
            router.push(url);
          }}
          onStale={() => router.refresh()} />
      )}
    </div>
  );
}

function Banner({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div role="status" className="mt-4 flex gap-3 rounded-lg border border-warning-600/30 bg-warning-50 p-3 text-sm text-warning-800 [&_svg]:size-5 [&_svg]:shrink-0">
      {icon}<p>{children}</p>
    </div>
  );
}

/** Photo with a soft placeholder (first letter) while it loads or if it fails. */
function Photo({ src, name, className }: { src: string | null; name: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className={cn("relative block overflow-hidden bg-cream-100", className)}>
      <span className="absolute inset-0 grid place-items-center text-2xl font-semibold text-brand-700/40" aria-hidden>{name.slice(0, 1).toUpperCase()}</span>
      {src && !failed && (
        // eslint-disable-next-line @next/next/no-img-element -- Cloudinary / tenant storage URLs
        <img src={src} alt="" loading="lazy" onError={() => setFailed(true)} className="relative size-full object-cover" />
      )}
    </span>
  );
}

/** Round picture tiles, one per category: jump straight to a section. */
function CategoryTiles({ categories }: { categories: ClientCategory[] }) {
  if (categories.length < 2) return null;
  return (
    <section aria-label="Browse by category" className="pt-5">
      <div className="-mx-4 flex gap-4 overflow-x-auto px-4 pb-1">
        {categories.map((c) => {
          const pic = c.imageUrl ?? c.products.find((p) => p.imageUrl)?.imageUrl ?? null;
          return (
            <a key={c.id} href={`#cat-${c.id}`} className="flex w-18 shrink-0 flex-col items-center gap-1.5 text-center">
              {pic ? <Photo src={pic} name={c.name} className="size-16 rounded-full ring-2 ring-surface shadow-card" />
                : <span className="grid size-16 place-items-center rounded-full bg-cream-100 text-brand-700 shadow-card"><UtensilsCrossed className="size-6" aria-hidden /></span>}
              <span className="line-clamp-2 text-xs font-medium leading-tight text-ink-800">{c.name}</span>
            </a>
          );
        })}
      </div>
    </section>
  );
}

/** Sticky category pills; the one for the section on screen is highlighted and kept in view. */
function CategoryNav({ categories }: { categories: ClientCategory[] }) {
  const [active, setActive] = useState<string | null>(null);
  const navRef = useRef<HTMLElement>(null);
  const ids = categories.map((c) => c.id).join(",");
  useEffect(() => {
    if (!ids) return;
    const seen = new Map<string, number>();
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) seen.set((e.target as HTMLElement).dataset.cat!, e.isIntersecting ? e.boundingClientRect.top : Infinity);
      let best: string | null = null; let top = Infinity;
      for (const [id, t] of seen) if (t < top) { top = t; best = id; }
      if (best) setActive(best);
    }, { rootMargin: "-170px 0px -55% 0px" });
    document.querySelectorAll<HTMLElement>("section[data-cat]").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [ids]);
  useEffect(() => {
    if (!active) return;
    navRef.current?.querySelector<HTMLElement>(`[data-pill="${active}"]`)?.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
  }, [active]);
  return (
    <nav ref={navRef} aria-label="Categories" className="-mx-4 mt-2 flex gap-2 overflow-x-auto px-4 pb-2">
      {categories.map((c) => (
        <a key={c.id} href={`#cat-${c.id}`} data-pill={c.id} aria-current={active === c.id ? "true" : undefined}
          className={cn("shrink-0 rounded-full px-3 py-1 text-sm transition-colors",
            active === c.id ? "bg-primary font-medium text-white" : "bg-cream-100 text-brand-800")}>
          {c.name}
        </a>
      ))}
    </nav>
  );
}

function ProductRow({ p, money, canOrder, inCart, onAdd }: {
  p: ClientProduct; money: (m: number) => string; canOrder: boolean; inCart: number; onAdd: () => void;
}) {
  const unavailable = p.unavailable === "sold_out" ? "Sold out" : p.unavailable === "not_now" ? "Not available now" : null;
  return (
    <li className={cn("flex gap-3 p-4", unavailable && "opacity-60")}>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <FoodTypeMark type={p.foodType} />
          {p.featured && <span className="rounded bg-cream-200 px-1.5 text-[11px] font-medium text-brand-800">Bestseller</span>}
        </div>
        <h3 className="mt-1 font-medium">{p.name}</h3>
        <p className="text-sm font-medium text-ink-700">{p.variants.length > 1 ? "from " : ""}{money(p.price)}</p>
        {p.description && <p className="mt-1 line-clamp-2 text-sm text-ink-500">{p.description}</p>}
      </div>
      <div className={cn("relative flex w-28 shrink-0 flex-col items-center", p.imageUrl ? "pb-3" : "justify-center")}>
        {p.imageUrl && <Photo src={p.imageUrl} name={p.name} className="size-28 rounded-xl" />}
        {unavailable ? (
          <span className={cn("text-xs font-medium text-ink-500", p.imageUrl && "absolute -bottom-1 rounded-md bg-surface px-2 py-1 shadow-card")}>{unavailable}</span>
        ) : canOrder ? (
          <Button size="sm" variant="secondary" onClick={onAdd} aria-label={`Add ${p.name}`}
            className={cn("w-24 font-semibold text-brand-700", p.imageUrl && "absolute -bottom-1 bg-surface shadow-card hover:bg-cream-50")}>
            {inCart > 0 ? `Add · ${inCart}` : "Add"}
          </Button>
        ) : null}
      </div>
    </li>
  );
}

function CartSheet(props: Props & {
  lines: Line[]; products: Map<string, ClientProduct>; money: (m: number) => string; canOrder: boolean;
  pendingKey: string | null; setPendingKey: (k: string | null) => void; setQty: (uid: string, q: number) => void;
  onClose: () => void; onPlaced: (url: string) => void; onStale: () => void;
}) {
  const { lines, products, money, settings, onClose } = props;
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState("");
  const [updates, setUpdates] = useState(false);
  const [offers, setOffers] = useState(false);
  const [result, setResult] = useState<Extract<CheckoutResult, { ok: false }> | null>(null);
  const [pending, start] = useTransition();
  const [codeInput, setCodeInput] = useState("");
  const [appliedCode, setAppliedCode] = useState("");
  const [quote, setQuote] = useState<{ key: string; data: QuoteResult } | null>(null);

  // Offers and coupon codes are decided on the server for this cart; the total shown uses that discount.
  const base = lines.length ? priceCart(products, lines, settings) : null;
  const phoneForQuote = normalisePhone(phone);
  const cartKey = lines.map((l) => `${l.productId}:${l.variantId}:${l.addonIds.join(",")}:${l.quantity}`).join("|");
  const quoteKey = base?.ok ? `${cartKey}#${base.pricing.subtotal}#${appliedCode}#${phoneForQuote && phoneForQuote !== "invalid" ? phoneForQuote : ""}` : "";
  useEffect(() => {
    if (!quoteKey) return;
    let live = true;
    const t = setTimeout(async () => {
      const data = await quoteQrCheckout(props.slug, props.token, {
        lines: lines.map(({ productId, variantId, addonIds, quantity, notes }) => ({ productId, variantId, addonIds, quantity, notes: notes ?? null })),
        couponCode: appliedCode, customerPhone: phoneForQuote && phoneForQuote !== "invalid" ? phoneForQuote : "",
      }).catch((): QuoteResult => ({ ok: false, message: "Couldn't check offers right now." }));
      if (live) setQuote({ key: quoteKey, data });
    }, 400);
    return () => { live = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- quoteKey captures the cart, code and phone
  }, [quoteKey]);
  const q = quote && quote.key === quoteKey && quote.data.ok ? quote.data : null;
  const quoting = Boolean(quoteKey) && quote?.key !== quoteKey;
  const priced = base?.ok && q?.couponDiscount ? priceCart(products, lines, settings, { couponDiscount: q.couponDiscount }) : base;
  const problemFor = new Map((priced && !priced.ok ? priced.problems : []).map((pr) => [lines[pr.line]?.uid, pr.message]));
  const serverProblem = new Map((result?.problems ?? []).map((pr) => [pr.productId, pr.message]));

  useEffect(() => { if (lines.length === 0) onClose(); }, [lines.length, onClose]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!priced?.ok) return;
    const key = props.pendingKey ?? crypto.randomUUID();
    props.setPendingKey(key);
    setResult(null);
    start(async () => {
      let r: CheckoutResult;
      try {
        r = await placeQrOrder(props.slug, props.token, {
          idempotencyKey: key, expectedTotal: priced.pricing.total,
          lines: lines.map(({ productId, variantId, addonIds, quantity, notes }) => ({ productId, variantId, addonIds, quantity, notes: notes ?? null })),
          customerName: name, customerPhone: phone, notes: note, updatesConsent: updates, offersConsent: offers,
          couponCode: appliedCode,
        });
      } catch {
        // Network failure: keep the key so a retry cannot create a second order.
        setResult({ ok: false, message: "We couldn't reach the restaurant. Check your connection and try again.", retryable: true });
        return;
      }
      if (r.ok) { props.onPlaced(r.orderUrl); return; }
      if (!r.retryable) props.setPendingKey(null);
      if (r.newTotal !== undefined || r.problems) props.onStale();
      setResult(r);
    });
  }

  const fe = result?.fieldErrors ?? {};
  return (
    <Sheet title="Your order" onClose={props.onClose} footer={
      <Button type="submit" form="checkout" size="lg" className="w-full" disabled={!props.canOrder || !priced?.ok || pending || quoting}>
        {!props.canOrder ? "Ordering is unavailable" : pending ? "Placing order…" : priced?.ok ? `Place order · ${money(priced.pricing.total)}` : "Check your cart"}
      </Button>
    }>
      <ul className="divide-y divide-ink-100">
        {lines.map((l) => {
          const p = products.get(l.productId);
          if (!p) return null;
          const v = p.variants.find((x) => x.id === l.variantId);
          const extras = p.addonGroups.flatMap((g) => g.addons).filter((a) => l.addonIds.includes(a.id));
          const unit = (v?.price ?? p.price) + extras.reduce((s, a) => s + a.price, 0);
          const problem = problemFor.get(l.uid) ?? serverProblem.get(l.productId);
          return (
            <li key={l.uid} className="py-3">
              <div className="flex items-start gap-3">
                <FoodTypeMark type={p.foodType} className="mt-1" />
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{p.name}{v ? ` · ${v.name}` : ""}</p>
                  {extras.length > 0 && <p className="text-xs text-ink-500">{extras.map((a) => a.name).join(", ")}</p>}
                  {l.notes && <p className="text-xs italic text-ink-500">“{l.notes}”</p>}
                  {problem && <p className="mt-1 text-xs font-medium text-danger-600">{problem}</p>}
                </div>
                <p className="text-sm font-medium">{money(unit * l.quantity)}</p>
              </div>
              <div className="mt-2 flex items-center justify-end gap-2">
                <button type="button" onClick={() => props.setQty(l.uid, 0)} className="grid size-9 place-items-center rounded-lg text-ink-500 hover:bg-ink-50" aria-label={`Remove ${p.name}`}><Trash2 className="size-4" /></button>
                <Stepper value={l.quantity} onChange={(n) => props.setQty(l.uid, n)} label={`Quantity of ${p.name}`} />
              </div>
            </li>
          );
        })}
      </ul>

      {priced?.ok && (
        <dl className="mt-2 space-y-1 border-t border-ink-100 pt-3 text-sm">
          <Row label="Item total" value={money(priced.pricing.subtotal)} />
          {priced.pricing.discount > 0 && q?.coupon && (
            <Row label={q.coupon.auto ? `Offer: ${q.coupon.name}` : `Code ${q.coupon.code}`} value={`− ${money(priced.pricing.discount)}`} />
          )}
          {priced.pricing.tax > 0 && <Row label={priced.pricing.taxInclusive ? "Taxes (included)" : "Taxes"} value={money(priced.pricing.tax)} />}
          {priced.pricing.serviceCharge > 0 && <Row label="Service charge" value={money(priced.pricing.serviceCharge)} />}
          <Row label="To pay" value={money(priced.pricing.total)} strong />
        </dl>
      )}

      {q && q.offers.length > 0 && (
        <ul className="mt-3 space-y-1 rounded-lg bg-brand-50 p-3 text-sm text-brand-800" aria-label="Offers">
          {q.offers.map((o) => (
            <li key={o.name} className="flex gap-2"><Tag className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span><b>{o.name}</b> · {offerSummary(o)}{o.firstOrderOnly ? " · first order" : ""}{o.needsPhone ? " · add your mobile number" : ""}
                {o.description ? <span className="block text-xs text-brand-700">{o.description}</span> : null}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3">
        <label htmlFor="c-code" className="text-sm font-medium">Coupon code</label>
        <div className="mt-1 flex gap-2">
          <input id="c-code" value={codeInput} onChange={(e) => setCodeInput(e.target.value.toUpperCase())} maxLength={32} autoComplete="off"
            placeholder="Have a code?" className="h-11 min-w-0 flex-1 rounded-lg border border-ink-100 px-3 uppercase outline-none focus:border-brand-600" />
          {appliedCode && appliedCode === codeInput.trim() ? (
            <Button type="button" variant="secondary" onClick={() => { setAppliedCode(""); setCodeInput(""); }}>Remove</Button>
          ) : (
            <Button type="button" variant="secondary" disabled={codeInput.trim().length < 3} onClick={() => setAppliedCode(codeInput.trim())}>Apply</Button>
          )}
        </div>
        {appliedCode && quote?.key === quoteKey && (
          <p role="status" className={quote.data.ok && !quote.data.codeMessage ? "mt-1 text-xs text-brand-700" : "mt-1 text-xs text-danger-600"}>
            {!quote.data.ok ? quote.data.message : quote.data.codeMessage ?? `Code ${appliedCode} applied.`}
          </p>
        )}
        {fe.couponCode && <p className="mt-1 text-xs text-danger-600">{fe.couponCode}</p>}
      </div>

      <form id="checkout" onSubmit={submit} className="mt-5 space-y-4" noValidate>
        <Field id="c-name" label="Your name" error={fe.customerName}>
          <input id="c-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoComplete="given-name" required
            className="h-11 w-full rounded-lg border border-ink-100 px-3 outline-none focus:border-brand-600" />
        </Field>
        <Field id="c-phone" label="Mobile number" hint="Optional. For WhatsApp updates and loyalty points." error={fe.customerPhone}>
          <input id="c-phone" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={20} inputMode="tel" autoComplete="tel"
            placeholder="98765 43210" className="h-11 w-full rounded-lg border border-ink-100 px-3 outline-none focus:border-brand-600" />
        </Field>
        <Field id="c-note" label="Note for the kitchen" hint="Optional" error={fe.notes}>
          <textarea id="c-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} rows={2}
            className="w-full rounded-lg border border-ink-100 px-3 py-2 outline-none focus:border-brand-600" />
        </Field>
        <label className="flex gap-3 text-sm"><input type="checkbox" checked={updates} onChange={(e) => setUpdates(e.target.checked)} className="mt-0.5 size-4 accent-brand-700" />{CONSENT_WORDING.updates}</label>
        <label className="flex gap-3 text-sm"><input type="checkbox" checked={offers} onChange={(e) => setOffers(e.target.checked)} className="mt-0.5 size-4 accent-brand-700" />{CONSENT_WORDING.offers}</label>
        <p className="rounded-lg bg-cream-100 p-3 text-sm text-ink-700">
          <strong>Payment:</strong> {props.upiEnabled ? "after placing your order you can pay by UPI, or pay at the counter." : "pay at the counter or to our staff."}
        </p>
        {result && (
          <p role="alert" className="flex gap-2 rounded-lg border border-danger-600/30 bg-danger-50 p-3 text-sm text-danger-700">
            <AlertCircle className="size-5 shrink-0" />{result.message}
          </p>
        )}
      </form>
    </Sheet>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={cn("flex justify-between", strong && "pt-1 text-base font-semibold")}>
      <dt className={strong ? "" : "text-ink-500"}>{label}</dt><dd>{value}</dd>
    </div>
  );
}

function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: string; error?: string; children: React.ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium">{label}</label>
      {hint && <p className="text-xs text-ink-500">{hint}</p>}
      <div className="mt-1">{children}</div>
      {error && <p className="mt-1 text-xs font-medium text-danger-600">{error}</p>}
    </div>
  );
}
