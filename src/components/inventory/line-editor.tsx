"use client";

import { useState } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type EditorIngredient = { id: string; name: string; unitId: string; unitCode: string; dimension: string; stock?: number | null };
export type EditorUnit = { id: string; code: string; dimension: string };
export type LineColumn = "qty" | "unit" | "cost" | "tax" | "reason" | "wastage" | "batch" | "expiry";
export type LineRow = { key: string; poItemId?: string; ingredientId: string; qty: string; unitId: string; cost?: string; tax?: string; reason?: string; wastage?: string; batch?: string; expiry?: string; note?: string };

const LABEL: Record<LineColumn, string> = {
  qty: "Quantity", unit: "Unit", cost: "Price / unit (₹)", tax: "Tax %", reason: "Reason", wastage: "Wastage %", batch: "Batch", expiry: "Expiry",
};
const input = "h-9 w-full rounded-md border border-ink-200 bg-surface px-2 text-sm outline-none focus:border-brand-500 disabled:bg-ink-50";
let seq = 0;
const newKey = () => `r${++seq}`;

/**
 * Rows of ingredient lines posted as one JSON field (`name`). The server
 * validates every value again; this only helps people type them.
 */
export function LineEditor({
  name = "items", ingredients, units, columns, initial = [], fixed = false, qtyLabel, addLabel = "Add ingredient", showStock = false,
}: {
  name?: string; ingredients: EditorIngredient[]; units: EditorUnit[]; columns: LineColumn[]; initial?: Omit<LineRow, "key">[];
  /** Lines come from a purchase order: no adding/removing or changing the item. */
  fixed?: boolean; qtyLabel?: string; addLabel?: string; showStock?: boolean;
}) {
  const [rows, setRows] = useState<LineRow[]>(() => (initial.length ? initial : fixed ? [] : [blank()]).map((r) => ({ ...r, key: newKey() })));
  const byId = new Map(ingredients.map((i) => [i.id, i]));

  function blank(): Omit<LineRow, "key"> { return { ingredientId: "", qty: "", unitId: "" }; }
  const set = (key: string, patch: Partial<LineRow>) => setRows((cur) => cur.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const used = new Set(rows.map((r) => r.ingredientId));
  const payload = rows.filter((r) => r.ingredientId).map((r) => ({
    poItemId: r.poItemId, ingredientId: r.ingredientId, qty: r.qty, unitId: r.unitId, cost: r.cost, tax: r.tax,
    reason: r.reason, wastage: r.wastage, batch: r.batch, expiry: r.expiry,
  }));

  return (
    <div className="space-y-2">
      <input type="hidden" name={name} value={JSON.stringify(payload)} />
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr className="text-left text-xs uppercase tracking-wide text-ink-500">
              <th className="py-1 pr-2 font-medium">Item</th>
              {columns.map((c) => <th key={c} className="px-1 py-1 font-medium">{c === "qty" && qtyLabel ? qtyLabel : LABEL[c]}</th>)}
              {!fixed && <th className="w-8" />}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const ing = byId.get(r.ingredientId);
              const unitChoices = ing ? units.filter((u) => u.dimension === ing.dimension) : [];
              return (
                <tr key={r.key} className="align-top">
                  <td className="py-1 pr-2">
                    {fixed ? (
                      <p className="py-2 font-medium text-ink-900">{ing?.name ?? "—"}{r.note && <span className="block text-xs font-normal text-ink-500">{r.note}</span>}</p>
                    ) : (
                      <select aria-label={`Item ${i + 1}`} value={r.ingredientId} className={input}
                        onChange={(e) => { const n = byId.get(e.target.value); set(r.key, { ingredientId: e.target.value, unitId: n?.unitId ?? "" }); }}>
                        <option value="">Choose…</option>
                        {ingredients.map((o) => <option key={o.id} value={o.id} disabled={used.has(o.id) && o.id !== r.ingredientId}>{o.name}</option>)}
                      </select>
                    )}
                    {showStock && ing && ing.stock != null && <p className="mt-0.5 text-xs text-ink-500">In stock: {ing.stock} {ing.unitCode}</p>}
                  </td>
                  {columns.map((c) => (
                    <td key={c} className={cn("px-1 py-1", c === "reason" ? "min-w-40" : c === "unit" ? "w-24" : "w-28")}>
                      {c === "unit" ? (
                        fixed ? <p className="py-2 text-ink-700">{units.find((u) => u.id === r.unitId)?.code ?? ""}</p> : (
                          <select aria-label={`Unit ${i + 1}`} value={r.unitId} disabled={!ing} onChange={(e) => set(r.key, { unitId: e.target.value })} className={input}>
                            {unitChoices.map((u) => <option key={u.id} value={u.id}>{u.code}</option>)}
                          </select>
                        )
                      ) : (
                        <input aria-label={`${LABEL[c]} ${i + 1}`} value={r[c] ?? ""} onChange={(e) => set(r.key, { [c]: e.target.value })}
                          type={c === "expiry" ? "date" : "text"} inputMode={c === "reason" || c === "batch" || c === "expiry" ? undefined : "decimal"}
                          placeholder={c === "qty" && ing && !columns.includes("unit") ? ing.unitCode : undefined}
                          maxLength={c === "reason" ? 120 : c === "batch" ? 40 : 14} className={input} />
                      )}
                    </td>
                  ))}
                  {!fixed && (
                    <td className="py-1">
                      <button type="button" aria-label={`Remove line ${i + 1}`} onClick={() => setRows((cur) => cur.filter((x) => x.key !== r.key))}
                        className="grid size-9 place-items-center rounded-md text-ink-400 hover:bg-ink-50 hover:text-danger-600"><X className="size-4" /></button>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!fixed && (
        <Button type="button" size="sm" variant="secondary" onClick={() => setRows((cur) => [...cur, { ...blank(), key: newKey() }])}
          disabled={rows.length >= ingredients.length}>
          <Plus />{addLabel}
        </Button>
      )}
    </div>
  );
}
