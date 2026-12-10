import { cva, type VariantProps } from "class-variance-authority";
import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

const badgeVariants = cva("inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset", {
  variants: {
    tone: {
      neutral: "bg-ink-50 text-ink-700 ring-ink-100",
      success: "bg-brand-50 text-brand-700 ring-brand-200",
      warning: "bg-warning-50 text-warning-800 ring-warning-600/30",
      danger: "bg-danger-50 text-danger-700 ring-danger-600/30",
      info: "bg-info-50 text-info-700 ring-info-700/20",
    },
  },
  defaultVariants: { tone: "neutral" },
});

export type BadgeTone = NonNullable<VariantProps<typeof badgeVariants>["tone"]>;

export function Badge({ className, tone, ...props }: HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badgeVariants>) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />;
}
