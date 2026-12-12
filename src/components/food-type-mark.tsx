import { cn } from "@/lib/utils";

const FOOD_STYLE: Record<string, { cls: string; label: string }> = {
  veg: { cls: "border-brand-600 after:bg-brand-600", label: "Veg" },
  vegan: { cls: "border-brand-600 after:bg-brand-600", label: "Vegan" },
  egg: { cls: "border-warning-600 after:bg-warning-600", label: "Egg" },
  non_veg: { cls: "border-danger-600 after:bg-danger-600", label: "Non-veg" },
};

/** The square veg / non-veg mark used on Indian menus. */
export function FoodTypeMark({ type, className }: { type: string; className?: string }) {
  const s = FOOD_STYLE[type] ?? FOOD_STYLE.veg;
  return (
    <span title={s.label} aria-label={s.label} role="img"
      className={cn("relative inline-block size-3.5 shrink-0 rounded-[3px] border-2 after:absolute after:inset-[2px] after:rounded-full", s.cls, className)} />
  );
}
