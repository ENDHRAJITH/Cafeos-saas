import type { ReactNode } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Coffee } from "lucide-react";

export function AuthCard({ title, subtitle, children, footer }: { title: string; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <main className="grid min-h-screen place-items-center bg-cream-100 px-4 py-10">
      <div className="w-full max-w-sm space-y-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <span className="grid size-12 place-items-center rounded-xl bg-brand-700 text-white"><Coffee className="size-6" aria-hidden /></span>
          <div>
            <h1 className="text-xl font-semibold">{title}</h1>
            {subtitle && <p className="text-sm text-ink-500">{subtitle}</p>}
          </div>
        </div>
        <Card><CardContent className="p-6">{children}</CardContent></Card>
        {footer && <div className="text-center text-sm text-ink-500">{footer}</div>}
      </div>
    </main>
  );
}
