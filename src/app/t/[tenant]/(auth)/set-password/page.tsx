import { Suspense } from "react";
import { AuthCard } from "@/components/auth-card";
import { Skeleton } from "@/components/ui/skeleton";
import { setPassword } from "../../auth-actions";
import { PasswordFields } from "./password-fields";

export default function SetPasswordPage({ params }: PageProps<"/t/[tenant]/set-password">) {
  return (
    <Suspense fallback={<AuthCard title="Choose a password"><Skeleton className="h-32" /></AuthCard>}>
      <Inner params={params} />
    </Suspense>
  );
}

async function Inner({ params }: { params: PageProps<"/t/[tenant]/set-password">["params"] }) {
  const { tenant: slug } = await params;
  return (
    <AuthCard title="Choose a password" subtitle="At least 10 characters, with a letter and a number.">
      <PasswordFields action={setPassword.bind(null, slug)} />
    </AuthCard>
  );
}
