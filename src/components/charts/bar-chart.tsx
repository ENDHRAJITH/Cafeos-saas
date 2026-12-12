"use client";
import { useId, useState } from "react";
import { cn } from "@/lib/utils";

export type BarDatum = { key: string; label: string; value: number; display: string; detail?: string };

/**
 * Single-series column chart (one hue, no legend). Each bar is a focusable hit
 * target with a tooltip; every value is also in the table below the chart.
 */
export function BarChart({ data, title, height = 200, labelEvery }: {
  data: BarDatum[]; title: string; height?: number; labelEvery?: number;
}) {
  const [active, setActive] = useState<number | null>(null);
  const id = useId();
  const max = Math.max(0, ...data.map((d) => d.value));
  const step = labelEvery ?? Math.max(1, Math.ceil(data.length / 10));
  const a = active !== null ? data[active] : null;
  return (
    <figure className="space-y-2">
      <div className="relative" style={{ height }}>
        {/* recessive grid: top, middle, baseline */}
        {[0, 0.5, 1].map((f) => (
          <div key={f} aria-hidden className={cn("absolute inset-x-0 border-t", f === 1 ? "border-ink-300" : "border-ink-100")} style={{ top: `${f * 100}%` }} />
        ))}
        <div role="list" aria-label={title} className="absolute inset-0 flex items-end gap-0.5">
          {data.map((d, i) => {
            const h = max > 0 ? Math.max(d.value > 0 ? 2 : 0, (d.value / max) * 100) : 0;
            return (
              <div key={d.key} role="listitem" tabIndex={0} aria-label={`${d.label}: ${d.display}${d.detail ? `, ${d.detail}` : ""}`}
                aria-describedby={active === i ? id : undefined}
                onPointerEnter={() => setActive(i)} onPointerLeave={() => setActive(null)} onFocus={() => setActive(i)} onBlur={() => setActive(null)}
                className="group flex h-full min-w-0 flex-1 items-end outline-none">
                <div className={cn("w-full rounded-t bg-brand-500 transition-colors group-hover:bg-brand-600 group-focus-visible:bg-brand-700",
                  active === i && "bg-brand-700")} style={{ height: `${h}%` }} />
              </div>
            );
          })}
        </div>
        {a && active !== null && (
          <div id={id} role="tooltip" className="pointer-events-none absolute -top-2 z-10 -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-md bg-ink-900 px-2.5 py-1.5 text-xs text-white shadow"
            style={{ left: `${((active + 0.5) / data.length) * 100}%` }}>
            <p className="font-semibold tabular-nums">{a.display}</p>
            <p className="text-ink-300">{a.label}{a.detail ? ` · ${a.detail}` : ""}</p>
          </div>
        )}
      </div>
      <div aria-hidden className="flex gap-0.5 text-[11px] text-ink-500">
        {data.map((d, i) => <span key={d.key} className="min-w-0 flex-1 truncate text-center">{i % step === 0 ? d.label : ""}</span>)}
      </div>
      <figcaption className="sr-only">{title}</figcaption>
    </figure>
  );
}

/** Horizontal bars for ranked lists (items, categories). Value labels sit at the bar end. */
export function RankBars({ data, title }: { data: BarDatum[]; title: string }) {
  const max = Math.max(0, ...data.map((d) => d.value));
  return (
    <ul aria-label={title} className="space-y-2.5">
      {data.map((d) => (
        <li key={d.key} className="text-sm">
          <div className="flex items-baseline justify-between gap-3">
            <span className="truncate text-ink-800">{d.label}</span>
            <span className="shrink-0 tabular-nums text-ink-900">{d.display}{d.detail && <span className="ml-1.5 text-xs text-ink-500">{d.detail}</span>}</span>
          </div>
          <div className="mt-1 h-2 rounded-full bg-ink-50">
            <div className="h-2 rounded-full bg-brand-500" style={{ width: `${max > 0 ? Math.max(1, (d.value / max) * 100) : 0}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}
