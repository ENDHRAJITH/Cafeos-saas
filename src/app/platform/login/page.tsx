import type { Metadata } from "next";
import { Logo } from "@/components/brand";
import { Card, CardContent } from "@/components/ui/card";
import { platformSignIn } from "../auth-actions";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Platform sign in" };

export default function PlatformLoginPage() {
  return (
    <main className="grid min-h-screen place-items-center bg-brand-900 px-4">
      <div className="w-full max-w-sm space-y-6">
        <Logo inverted className="justify-center" />
        <Card>
          <CardContent className="space-y-5 p-6">
            <div className="space-y-1">
              <h1 className="text-lg font-semibold">Platform console</h1>
              <p className="text-sm text-ink-500">For CafeOS staff only. All access is audited.</p>
            </div>
            <LoginForm action={platformSignIn} />
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
