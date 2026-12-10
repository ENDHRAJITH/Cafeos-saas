import { AlertTriangle, CheckCircle2, Info, XCircle } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

const tones = {
  info: { cls: "bg-info-50 text-info-700 border-info-700/20", Icon: Info },
  success: { cls: "bg-brand-50 text-brand-800 border-brand-200", Icon: CheckCircle2 },
  warning: { cls: "bg-warning-50 text-warning-800 border-warning-600/30", Icon: AlertTriangle },
  danger: { cls: "bg-danger-50 text-danger-700 border-danger-600/30", Icon: XCircle },
} as const;

export function Alert({ tone = "info", title, children, className }: { tone?: keyof typeof tones; title?: string; children?: ReactNode; className?: string }) {
  const { cls, Icon } = tones[tone];
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={cn("flex gap-3 rounded-lg border px-4 py-3 text-sm", cls, className)}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="space-y-1">
        {title && <p className="font-medium">{title}</p>}
        {children && <div className="text-[0.8125rem] leading-relaxed opacity-90">{children}</div>}
      </div>
    </div>
  );
}
