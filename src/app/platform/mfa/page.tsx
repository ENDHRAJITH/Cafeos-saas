import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { ShieldCheck } from "lucide-react";
import { Logo } from "@/components/brand";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getPlatformIdentity } from "@/lib/auth/platform";
import { controlPlaneSession } from "@/lib/supabase/control-plane";
import { platformSignOut } from "../auth-actions";
import { CodeForm, EnrollPanel } from "./mfa-forms";
import { ThemeToggle } from "@/components/theme-toggle";

export const metadata: Metadata = { title: "Two-step verification" };

export default function PlatformMfaPage() {
  return (
    <main className="relative grid min-h-screen place-items-center bg-deep px-4 py-10">
      <ThemeToggle tone="dark" className="absolute right-3 top-3" />
      <div className="w-full max-w-sm space-y-6">
        <Logo inverted className="justify-center" />
        <Card>
          <CardContent className="space-y-5 p-6">
            <Suspense fallback={<Skeleton className="h-64 w-full" />}><MfaStep /></Suspense>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}

async function MfaStep() {
  const id = await getPlatformIdentity();
  if (!id) redirect("/platform/login");
  if (id.mfa === "ok") redirect("/platform");

  let factorId: string | null = null;
  if (id.mfa === "verify") {
    const { data } = await (await controlPlaneSession()).auth.mfa.listFactors();
    factorId = data?.totp[0]?.id ?? null;
  }
  return (
    <>
      <div className="space-y-1">
        <h1 className="flex items-center gap-2 text-lg font-semibold"><ShieldCheck className="size-5 text-brand-600" />Two-step verification</h1>
        <p className="text-sm text-ink-500">
          {id.mfa === "enroll"
            ? "The platform console holds every business's account. Protect it with an authenticator app before you continue."
            : `Signed in as ${id.user.email}. Enter the code from your authenticator app.`}
        </p>
      </div>
      {id.mfa === "enroll" ? <EnrollPanel /> : factorId ? <CodeForm factorId={factorId} /> : (
        <p className="text-sm text-danger-600">No authenticator found for this account. Ask a super admin to reset it.</p>
      )}
      <form action={platformSignOut} className="border-t border-ink-100 pt-4 text-center">
        <Button type="submit" variant="ghost" size="sm">Sign out</Button>
      </form>
    </>
  );
}
