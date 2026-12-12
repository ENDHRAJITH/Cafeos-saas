import type { LucideIcon } from "lucide-react";
import { Card } from "./card";

export function StatCard({ label, value, hint, icon: Icon }: { label: string; value: string | number; hint?: string; icon?: LucideIcon }) {
  return (
    <Card className="p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <p className="text-sm text-ink-500">{label}</p>
          <p className="text-xl font-semibold tabular-nums sm:text-2xl text-ink-900">{value}</p>
          {hint && <p className="text-xs text-ink-500">{hint}</p>}
        </div>
        {Icon && (
          <div className="grid size-9 place-items-center rounded-lg bg-brand-50 text-brand-700">
            <Icon className="size-4.5" aria-hidden />
          </div>
        )}
      </div>
    </Card>
  );
}
