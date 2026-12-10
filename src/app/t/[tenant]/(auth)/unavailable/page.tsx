import { Suspense } from "react";
import { notFound } from "next/navigation";
import { AuthCard } from "@/components/auth-card";
import { Skeleton } from "@/components/ui/skeleton";
import { resolveTenantBySlug } from "@/lib/tenancy/resolve";

const MESSAGES: Record<string, string> = {
  pending_approval: "This workspace is awaiting approval. The owner will receive an email when it is ready.",
  approved: "This workspace is being set up. Please check back shortly.",
  provisioning: "This workspace is being set up. Please check back shortly.",
  provisioning_failed: "This workspace is being set up. Our team has been notified of a delay.",
  suspended: "This workspace is temporarily unavailable. The owner can contact CafeOS support.",
  rejected: "This workspace is not available.",
  cancelled: "This workspace has been closed.",
};

export default function UnavailablePage({ params }: PageProps<"/t/[tenant]/unavailable">) {
  return (
    <Suspense fallback={<AuthCard title="Workspace unavailable"><Skeleton className="h-12" /></AuthCard>}>
      <Inner params={params} />
    </Suspense>
  );
}

async function Inner({ params }: { params: PageProps<"/t/[tenant]/unavailable">["params"] }) {
  const { tenant: slug } = await params;
  const t = await resolveTenantBySlug(slug);
  if (!t) notFound();
  return (
    <AuthCard title={t.displayName}>
      <p className="text-center text-sm text-ink-700">{MESSAGES[t.status] ?? "This workspace is not available right now."}</p>
    </AuthCard>
  );
}
