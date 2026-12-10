import { Suspense } from "react";
import Link from "next/link";
import { AuthCard } from "@/components/auth-card";
import { Skeleton } from "@/components/ui/skeleton";
import { requestPasswordReset } from "../../auth-actions";
import { ResetFields } from "./reset-fields";

export default function ForgotPasswordPage({ params }: PageProps<"/t/[tenant]/forgot-password">) {
  return (
    <Suspense fallback={<AuthCard title="Reset password"><Skeleton className="h-24" /></AuthCard>}>
      <Inner params={params} />
    </Suspense>
  );
}

async function Inner({ params }: { params: PageProps<"/t/[tenant]/forgot-password">["params"] }) {
  const { tenant: slug } = await params;
  return (
    <AuthCard title="Reset password" subtitle="We'll email you a link to choose a new password."
      footer={<Link href={`/t/${slug}/login`} className="hover:underline">Back to sign in</Link>}>
      <ResetFields action={requestPasswordReset.bind(null, slug)} />
    </AuthCard>
  );
}
