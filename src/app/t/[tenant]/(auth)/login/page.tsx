import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AuthCard } from "@/components/auth-card";
import { Alert } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { isTenantOperational, resolveTenantBySlug } from "@/lib/tenancy/resolve";
import { tenantSignIn } from "../../auth-actions";
import { LoginFields } from "./login-fields";

export default function TenantLoginPage(props: PageProps<"/t/[tenant]/login">) {
  return (
    <Suspense fallback={<AuthCard title="Sign in"><Skeleton className="h-40" /></AuthCard>}>
      <Login {...props} />
    </Suspense>
  );
}

async function Login({ params, searchParams }: PageProps<"/t/[tenant]/login">) {
  const [{ tenant: slug }, sp] = await Promise.all([params, searchParams]);
  const tenant = await resolveTenantBySlug(slug);
  if (!tenant) notFound();
  if (!isTenantOperational(tenant)) redirect(`/t/${slug}/unavailable`);
  return (
    <AuthCard title={tenant.displayName} subtitle="Staff sign in"
      footer={<Link href={`/t/${slug}/forgot-password`} className="hover:underline">Forgot your password?</Link>}>
      {sp.error === "not_member" && <Alert tone="warning" className="mb-4">Your account does not have access to this workspace.</Alert>}
      {sp.error === "link_expired" && <Alert tone="warning" className="mb-4">That link is invalid or has expired. Request a new one.</Alert>}
      <LoginFields action={tenantSignIn.bind(null, slug)} />
    </AuthCard>
  );
}
