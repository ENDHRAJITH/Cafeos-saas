"use client";
import { useState } from "react";
import { cn } from "@/lib/utils";

// Sequential ramp: one hue (brand green), light → dark. Index 0 = no orders.
const RAMP = ["bg-ink-50", "bg-brand-100", "bg-brand-200", "bg-brand-500", "bg-brand-700", "bg-brand-900"];

export type HeatCell = { row: number; col: number; value: number; display: string };

/** Rows × columns grid (e.g. weekday × hour). Each cell is focusable with a tooltip. */
export function Heatmap({ rows, cols, cells, title }: {
  rows: string[]; cols: { key: number; label: string; show: boolean }[]; cells: HeatCell[]; title: string;
}) {
  const [active, setActive] = useState<string | null>(null);
  const max = Math.max(0, ...cells.map((c) => c.value));
  const at = new Map(cells.map((c) => [`${c.row}:${c.col}`, c]));
  const level = (v: number) => (v <= 0 || max === 0 ? 0 : Math.min(5, 1 + Math.floor((v / max) * 4.999)));
  return (
    <figure className="space-y-3">
      <div className="overflow-x-auto">
        <table className="border-separate" style={{ borderSpacing: 2 }} aria-label={title}>
          <thead>
            <tr>
              <th className="w-10" />
              {cols.map((c) => <th key={c.key} scope="col" className="w-7 text-center text-[11px] font-normal text-ink-500">{c.show ? c.label : <span className="sr-only">{c.label}</span>}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, ri) => (
              <tr key={r}>
                <th scope="row" className="pr-2 text-left text-xs font-normal text-ink-500">{r}</th>
                {cols.map((c) => {
                  const cell = at.get(`${ri}:${c.key}`);
                  const k = `${ri}:${c.key}`;
                  const label = `${r} ${c.label}: ${cell?.display ?? "no orders"}`;
                  return (
                    <td key={c.key} className="relative p-0">
                      <div tabIndex={0} aria-label={label}
                        onPointerEnter={() => setActive(k)} onPointerLeave={() => setActive(null)} onFocus={() => setActive(k)} onBlur={() => setActive(null)}
                        className={cn("h-7 w-7 rounded outline-none ring-ink-900 focus-visible:ring-2", RAMP[level(cell?.value ?? 0)], active === k && "ring-2")} />
                      {active === k && (
                        <div role="tooltip" className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 -translate-x-1/2 whitespace-nowrap rounded-md bg-ink-900 px-2.5 py-1.5 text-xs text-ink-50 shadow">
                          <p className="font-semibold tabular-nums">{cell?.display ?? "No orders"}</p>
                          <p className="text-ink-300">{r} · {c.label}</p>
                        </div>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <figcaption className="flex items-center gap-2 text-xs text-ink-500">
        Fewer
        {RAMP.slice(1).map((c) => <span key={c} aria-hidden className={cn("inline-block size-3.5 rounded-sm", c)} />)}
        More orders
      </figcaption>
    </figure>
  );
}
