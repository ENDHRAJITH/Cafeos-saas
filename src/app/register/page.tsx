import { Suspense } from "react";
import type { Metadata } from "next";
import { Logo } from "@/components/brand";
import { Card, CardContent } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { getPublicPlans } from "@/lib/plans";
import { RegistrationForm } from "./registration-form";
import { ThemeToggle } from "@/components/theme-toggle";

export const metadata: Metadata = { title: "Register your cafe" };

export default function RegisterPage({ searchParams }: PageProps<"/register">) {
  return (
    <main className="min-h-screen bg-cream-50">
      <div className="mx-auto flex max-w-2xl flex-col gap-8 px-4 py-10">
        <div className="flex items-center justify-between"><Logo /><ThemeToggle /></div>
        <div className="space-y-2">
          <h1 className="text-3xl font-semibold tracking-tight">Register your business</h1>
          <p className="text-ink-500">Tell us about your cafe. Applications are reviewed before your workspace is created.</p>
        </div>
        <Card>
          <CardContent className="p-6 sm:p-8">
            <Suspense fallback={<div className="space-y-4">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-10" />)}</div>}>
              <Form searchParams={searchParams} />
            </Suspense>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}

async function Form({ searchParams }: { searchParams: PageProps<"/register">["searchParams"] }) {
  const [plans, sp] = await Promise.all([getPublicPlans().catch(() => null), searchParams]);
  if (!plans) {
    return <Alert tone="warning" title="Registration is not available yet">The platform has not been configured. Please check back soon.</Alert>;
  }
  if (!plans.length) return <Alert tone="info" title="No plans are open for registration">Please contact us.</Alert>;
  const defaultPlan = typeof sp.plan === "string" ? sp.plan : undefined;
  return <RegistrationForm plans={plans} defaultPlan={defaultPlan} rootDomain={process.env.PLATFORM_ROOT_DOMAIN ?? "cafeos.com"} />;
}
