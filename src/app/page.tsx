import { Suspense } from "react";
import Link from "next/link";
import { BarChart3, Boxes, ChefHat, Check, MessageCircle, QrCode, ShieldCheck, Users } from "lucide-react";
import { Logo } from "@/components/brand";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { FEATURES, INFRASTRUCTURE_LABEL, isFeatureKey } from "@/domain/plans/features";
import { formatMoney } from "@/domain/money";
import { getPublicPlans } from "@/lib/plans";
import { cn } from "@/lib/utils";
import { ThemeToggle } from "@/components/theme-toggle";

const PILLARS = [
  { icon: QrCode, title: "QR ordering", body: "Table, takeaway and counter QR codes open your branded menu. Prices are always verified on the server." },
  { icon: ChefHat, title: "Kitchen display", body: "Paid orders land on the kitchen screen in real time, with timers and station filters." },
  { icon: MessageCircle, title: "WhatsApp updates", body: "Order-ready alerts through your own WhatsApp Business number, with consent records." },
  { icon: Boxes, title: "Inventory & recipes", body: "Recipes deduct stock automatically. Food cost, wastage and suppliers in one place." },
  { icon: Users, title: "CRM & loyalty", body: "Customer history, segments, points and coupons that you configure." },
  { icon: BarChart3, title: "Reports", body: "Sales, products, peak hours and staff performance from your real data." },
];

export default function Home() {
  return (
    <div className="flex min-h-screen flex-col bg-surface">
      <header className="border-b border-ink-100">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4">
          <Logo />
          <nav className="flex items-center gap-1 sm:gap-2">
            <ThemeToggle />
            <Link href="/platform/login" className={buttonVariants({ variant: "ghost", size: "sm" })}><span className="hidden sm:inline">Platform sign in</span><span className="sm:hidden">Sign in</span></Link>
            <Link href="/register" className={buttonVariants({ size: "sm" })}><span className="hidden sm:inline">Register your cafe</span><span className="sm:hidden">Register</span></Link>
          </nav>
        </div>
      </header>

      <main className="flex-1">
        <section className="bg-gradient-to-b from-cream-100 to-surface">
          <div className="mx-auto grid max-w-6xl gap-10 px-4 py-20 lg:grid-cols-[1.2fr_1fr] lg:items-center">
            <div className="space-y-6">
              <p className="inline-flex items-center gap-2 rounded-full bg-surface px-3 py-1 text-xs font-medium text-brand-700 ring-1 ring-brand-200">
                <ShieldCheck className="size-3.5" aria-hidden /> Your data stays yours: isolated per business
              </p>
              <h1 className="text-4xl font-semibold leading-tight tracking-tight text-ink-900 sm:text-5xl">
                The operating system for your cafe.
              </h1>
              <p className="max-w-xl text-lg text-ink-500">
                QR ordering, POS billing, kitchen display, inventory, CRM and payments — one platform, built for independent cafes and restaurants.
              </p>
              <div className="flex flex-wrap gap-3">
                <Link href="/register" className={buttonVariants({ size: "lg" })}>Get started</Link>
                <a href="#plans" className={buttonVariants({ variant: "secondary", size: "lg" })}>See plans</a>
              </div>
            </div>
            <Card className="grid gap-3 p-6">
              <p className="text-sm font-medium text-ink-500">How an order flows</p>
              {["Customer scans the table QR", "Pays by UPI, card or at the counter", "Payment verified on our server", "Kitchen accepts and prepares", "Customer notified when ready"].map((s, i) => (
                <div key={s} className="flex items-center gap-3 text-sm">
                  <span className="grid size-6 place-items-center rounded-full bg-primary text-xs font-semibold text-white">{i + 1}</span>
                  {s}
                </div>
              ))}
            </Card>
          </div>
        </section>

        <section className="mx-auto max-w-6xl px-4 py-16">
          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {PILLARS.map(({ icon: Icon, title, body }) => (
              <div key={title} className="space-y-2">
                <div className="grid size-10 place-items-center rounded-lg bg-brand-50 text-brand-700"><Icon className="size-5" aria-hidden /></div>
                <h2 className="font-semibold">{title}</h2>
                <p className="text-sm text-ink-500">{body}</p>
              </div>
            ))}
          </div>
        </section>

        <section id="plans" className="border-t border-ink-100 bg-ink-50">
          <div className="mx-auto max-w-6xl space-y-8 px-4 py-16">
            <div className="space-y-2 text-center">
              <h2 className="text-3xl font-semibold tracking-tight">Plans</h2>
              <p className="text-ink-500">Start small; move to a dedicated database or deployment as you grow.</p>
            </div>
            <Suspense fallback={<div className="grid gap-6 md:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-96" />)}</div>}>
              <Plans />
            </Suspense>
          </div>
        </section>
      </main>

      <footer className="border-t border-ink-100 py-8 text-center text-sm text-ink-500">© CafeOS</footer>
    </div>
  );
}

async function Plans() {
  const plans = await getPublicPlans().catch(() => null);
  if (!plans) return <p className="text-center text-sm text-ink-500">Plans will be published soon.</p>;
  return (
    <div className="grid gap-6 md:grid-cols-3">
      {plans.map((p, i) => (
        <Card key={p.id} className={cn("flex flex-col p-6", i === 1 && "ring-2 ring-brand-600")}>
          <div className="space-y-1">
            <h3 className="text-lg font-semibold">{p.name}</h3>
            <p className="text-sm text-ink-500">{p.description}</p>
          </div>
          <div className="mt-4">
            {p.price_monthly_minor !== null && p.price_monthly_minor > 0 ? (
              <p><span className="text-3xl font-semibold">{formatMoney(p.price_monthly_minor, p.currency)}</span> <span className="text-sm text-ink-500">/ month</span></p>
            ) : (
              <p className="text-lg font-medium text-ink-700">Contact us for pricing</p>
            )}
            {p.trial_days > 0 && <p className="text-xs text-brand-700">{p.trial_days}-day free trial</p>}
          </div>
          <p className="mt-3 text-xs text-ink-500">{INFRASTRUCTURE_LABEL[p.infrastructure_model]}</p>
          <ul className="mt-4 flex-1 space-y-2 text-sm">
            {p.features.filter(isFeatureKey).map((f) => (
              <li key={f} className="flex gap-2"><Check className="mt-0.5 size-4 shrink-0 text-brand-600" aria-hidden />{FEATURES[f]}</li>
            ))}
          </ul>
          <Link href={`/register?plan=${p.code}`} className={cn(buttonVariants({ variant: i === 1 ? "primary" : "outline" }), "mt-6")}>Choose {p.name}</Link>
        </Card>
      ))}
    </div>
  );
}
