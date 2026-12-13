import type { ReactNode } from "react";
import { ChefHat, Coffee, QrCode, ShieldCheck } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { ThemeToggle } from "@/components/theme-toggle";

const POINTS = [
  { icon: QrCode, text: "QR ordering, POS billing and payments in one place" },
  { icon: ChefHat, text: "Kitchen display and order-ready alerts" },
  { icon: ShieldCheck, text: "Each business's data kept separate and audited" },
];

/** Sign-in style pages: brand panel on wide screens, a focused form card everywhere. */
export function AuthCard({ title, subtitle, children, footer }: { title: string; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <main className="grid min-h-screen lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <aside className="theme-fixed relative hidden overflow-hidden bg-brand-900 p-10 text-white lg:flex lg:flex-col lg:justify-between">
        <div aria-hidden className="pointer-events-none absolute -right-24 -top-24 size-96 rounded-full bg-brand-700/40 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -bottom-32 -left-16 size-96 rounded-full bg-fresh-500/10 blur-3xl" />
        <p className="relative inline-flex items-center gap-2 font-semibold tracking-tight">
          <span className="grid size-8 place-items-center rounded-lg bg-white/15"><Coffee className="size-4.5" aria-hidden /></span>CafeOS
        </p>
        <div className="relative space-y-6">
          <h2 className="max-w-sm text-3xl font-semibold leading-tight tracking-tight">Run your cafe from one calm screen.</h2>
          <ul className="space-y-3 text-sm text-brand-100/90">
            {POINTS.map(({ icon: Icon, text }) => (
              <li key={text} className="flex items-center gap-3">
                <span className="grid size-8 place-items-center rounded-lg bg-white/10"><Icon className="size-4" aria-hidden /></span>{text}
              </li>
            ))}
          </ul>
        </div>
        <p className="relative text-xs text-brand-200/60">Secure sign-in · every sensitive action is logged</p>
      </aside>
      <section className="relative grid place-items-center bg-cream-50 px-4 py-10">
        <ThemeToggle className="absolute right-3 top-3" />
        <div className="w-full max-w-sm space-y-6">
          <div className="flex flex-col items-center gap-3 text-center">
            <span className="grid size-12 place-items-center rounded-xl bg-primary text-white shadow-sm lg:hidden"><Coffee className="size-6" aria-hidden /></span>
            <div className="space-y-1">
              <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
              {subtitle && <p className="text-sm text-ink-500">{subtitle}</p>}
            </div>
          </div>
          <Card><CardContent className="p-6">{children}</CardContent></Card>
          {footer && <div className="text-center text-sm text-ink-500">{footer}</div>}
        </div>
      </section>
    </main>
  );
}
