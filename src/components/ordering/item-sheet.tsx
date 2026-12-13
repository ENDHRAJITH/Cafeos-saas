"use client";

import { useEffect, useRef, useState } from "react";
import { Minus, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FoodTypeMark } from "@/components/food-type-mark";
import type { CartLineInput } from "@/domain/ordering/cart";
import type { MenuProduct } from "@/domain/ordering/menu";

/** Bottom sheet / dialog, choose-a-size-and-extras sheet and quantity stepper shared by QR ordering and the POS. */
export function Sheet({ title, onClose, children, footer }: { title: string; onClose: () => void; children: React.ReactNode; footer: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; }, [onClose]);
  // Runs once per opening: focus the dialog, lock page scroll, close on Escape.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    ref.current?.focus();
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = ""; };
  }, []);
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-lg flex-col rounded-t-2xl bg-surface outline-none sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-ink-100 px-4 py-3">
          <h2 className="font-semibold">{title}</h2>
          <button type="button" onClick={onClose} className="grid size-9 place-items-center rounded-full hover:bg-ink-50" aria-label="Close"><X className="size-5" /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-4">{children}</div>
        <div className="border-t border-ink-100 p-4">{footer}</div>
      </div>
    </div>
  );
}

export function Stepper({ value, onChange, label }: { value: number; onChange: (n: number) => void; label: string }) {
  return (
    <div className="flex items-center rounded-lg border border-ink-100" role="group" aria-label={label}>
      <button type="button" className="grid size-9 place-items-center" onClick={() => onChange(value - 1)} aria-label="Fewer"><Minus className="size-4" /></button>
      <span className="w-8 text-center text-sm font-medium" aria-live="polite">{value}</span>
      <button type="button" className="grid size-9 place-items-center" onClick={() => onChange(value + 1)} disabled={value >= 50} aria-label="More"><Plus className="size-4" /></button>
    </div>
  );
}

export function ItemSheet({ product: p, money, onClose, onAdd, imageUrl = null }: {
  product: MenuProduct; money: (m: number) => string; onClose: () => void; onAdd: (l: CartLineInput) => void; imageUrl?: string | null;
}) {
  const [variantId, setVariantId] = useState<string | null>((p.variants.find((v) => v.isDefault) ?? p.variants[0])?.id ?? null);
  const [addonIds, setAddonIds] = useState<string[]>([]);
  const [qty, setQty] = useState(1);
  const [notes, setNotes] = useState("");
  const unit = (p.variants.find((v) => v.id === variantId)?.price ?? p.price)
    + p.addonGroups.flatMap((g) => g.addons).filter((a) => addonIds.includes(a.id)).reduce((s, a) => s + a.price, 0);
  const missing = p.addonGroups.find((g) => g.addons.filter((a) => addonIds.includes(a.id)).length < g.min);

  function toggle(groupId: string, addonId: string) {
    const g = p.addonGroups.find((x) => x.id === groupId)!;
    const inGroup = new Set(g.addons.map((a) => a.id));
    setAddonIds((cur) => {
      if (cur.includes(addonId)) return cur.filter((id) => id !== addonId);
      if (g.max === 1) return [...cur.filter((id) => !inGroup.has(id)), addonId];
      return cur.filter((id) => inGroup.has(id)).length >= g.max ? cur : [...cur, addonId];
    });
  }

  return (
    <Sheet title={p.name} onClose={onClose} footer={
      <div className="flex items-center gap-3">
        <Stepper value={qty} onChange={(n) => setQty(Math.max(1, n))} label="Quantity" />
        <Button size="lg" className="flex-1" disabled={!!missing}
          onClick={() => onAdd({ productId: p.id, variantId, addonIds, quantity: qty, notes: notes.trim() || null })}>
          {missing ? `Choose ${missing.name.toLowerCase()}` : `Add · ${money(unit * qty)}`}
        </Button>
      </div>
    }>
      {imageUrl && (
        // eslint-disable-next-line @next/next/no-img-element -- Cloudinary / tenant storage URLs
        <img src={imageUrl} alt="" className="mb-4 aspect-[4/3] w-full rounded-xl object-cover" />
      )}
      {p.description && <p className="mb-4 text-sm text-ink-500">{p.description}</p>}
      {p.variants.length > 0 && (
        <fieldset className="mb-5">
          <legend className="mb-2 text-sm font-semibold">Size</legend>
          <div className="space-y-1">
            {p.variants.map((v) => (
              <label key={v.id} className="flex items-center justify-between rounded-lg px-2 py-2 hover:bg-ink-50">
                <span className="flex items-center gap-3"><input type="radio" name="size" checked={variantId === v.id} onChange={() => setVariantId(v.id)} className="size-4 accent-brand-700" />{v.name}</span>
                <span className="text-sm text-ink-700">{money(v.price)}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {p.addonGroups.map((g) => (
        <fieldset key={g.id} className="mb-5">
          <legend className="mb-2 text-sm font-semibold">
            {g.name} <span className="font-normal text-ink-500">{g.min > 0 ? `· choose ${g.min === g.max ? g.min : `${g.min}–${g.max}`}` : g.max > 1 ? `· up to ${g.max}` : "· optional"}</span>
          </legend>
          <div className="space-y-1">
            {g.addons.map((a) => (
              <label key={a.id} className="flex items-center justify-between rounded-lg px-2 py-2 hover:bg-ink-50">
                <span className="flex items-center gap-3">
                  <input type={g.max === 1 ? "radio" : "checkbox"} name={`g-${g.id}`} checked={addonIds.includes(a.id)}
                    onChange={() => toggle(g.id, a.id)} onClick={(e) => { if (g.max === 1 && g.min === 0 && addonIds.includes(a.id)) { e.preventDefault(); toggle(g.id, a.id); } }}
                    className="size-4 accent-brand-700" />
                  <FoodTypeMark type={a.foodType} />{a.name}
                </span>
                <span className="text-sm text-ink-700">{a.price ? `+${money(a.price)}` : "Free"}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      <label className="block text-sm font-semibold" htmlFor="item-notes">Cooking note <span className="font-normal text-ink-500">(optional)</span></label>
      <input id="item-notes" value={notes} maxLength={200} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. less spicy"
        className="mt-2 h-10 w-full rounded-lg border border-ink-100 px-3 text-sm outline-none focus:border-brand-600" />
    </Sheet>
  );
}
