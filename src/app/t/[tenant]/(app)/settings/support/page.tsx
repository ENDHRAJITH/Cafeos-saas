import { Suspense } from "react";
import { LifeBuoy, ShieldCheck } from "lucide-react";
import { ActionButton } from "@/components/action-button";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { requireStaff } from "@/lib/auth/tenant";
import { isControlPlaneConfigured } from "@/lib/env";
import { grantStatus, listSupportGrants, type SupportGrant } from "@/lib/support/access";
import { formatDateTime, requestTime } from "@/lib/utils";
import { decideSupportAccess } from "./actions";

export default function SupportAccessPage({ params }: PageProps<"/t/[tenant]/settings/support">) {
  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader title="Support access" description="CafeOS support can only look at your business after you say yes, for a limited time, and read-only." />
      <Suspense fallback={<PageSkeleton />}><Support params={params} /></Suspense>
    </div>
  );
}

const TONE = { requested: "warning", approved: "success", declined: "neutral", revoked: "neutral", expired: "neutral" } as const;
const LABEL = { requested: "Waiting for you", approved: "Active", declined: "Declined", revoked: "Ended", expired: "Expired" } as const;

async function Support({ params }: { params: PageProps<"/t/[tenant]/settings/support">["params"] }) {
  const { tenant: slug } = await params;
  const ctx = await requireStaff(slug, "settings.manage");
  if (!isControlPlaneConfigured()) {
    return <Alert tone="info" title="Not used on this deployment">This is a dedicated installation: CafeOS staff have no access path to your data.</Alert>;
  }
  const grants = await listSupportGrants(ctx.tenant.id, { limit: 30 });
  const now = new Date(requestTime());
  const owner = ctx.role.isOwner;
  const who = (g: SupportGrant) => g.platform_users?.full_name ?? g.platform_users?.email ?? "CafeOS support";

  return (
    <>
      <Card>
        <CardContent className="grid gap-3 p-5 text-sm text-ink-600 sm:grid-cols-3">
          <p className="flex gap-2"><ShieldCheck className="size-4 shrink-0 text-brand-600" />Read-only: support can&apos;t change orders, menu, money or staff.</p>
          <p className="flex gap-2"><ShieldCheck className="size-4 shrink-0 text-brand-600" />Customer names, phone numbers and payment references stay hidden.</p>
          <p className="flex gap-2"><ShieldCheck className="size-4 shrink-0 text-brand-600" />Access ends on its own. Every look is in your audit log.</p>
        </CardContent>
      </Card>
      {!owner && <Alert tone="info">Only the business owner can approve or end support access.</Alert>}
      {grants.length === 0 ? (
        <EmptyState icon={LifeBuoy} title="No support requests" description="If you contact CafeOS support and they need to look at your setup, their request appears here for you to approve." />
      ) : (
        <div className="space-y-3">
          {grants.map((g) => {
            const st = grantStatus(g, now);
            return (
              <Card key={g.id}>
                <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <CardTitle className="text-base">{who(g)}</CardTitle>
                    <CardDescription>Asked {formatDateTime(g.created_at)} · for {g.hours} {g.hours === 1 ? "hour" : "hours"}</CardDescription>
                  </div>
                  <Badge tone={TONE[st]}>{LABEL[st]}</Badge>
                </CardHeader>
                <CardContent className="space-y-3">
                  <p className="rounded-lg bg-ink-50 px-3 py-2 text-sm text-ink-800">“{g.reason}”</p>
                  {st === "approved" && <p className="text-sm text-ink-600">Access ends {formatDateTime(g.expires_at)}.</p>}
                  {g.decided_by && st !== "requested" && <p className="text-xs text-ink-500">Decided {g.decided_at ? formatDateTime(g.decided_at) : ""} by {g.decided_by.replace(/^(owner|platform):/, "")}</p>}
                  {owner && st === "requested" && (
                    <div className="flex flex-wrap gap-2">
                      <ActionButton action={decideSupportAccess.bind(null, slug, g.id, "approve")}
                        confirm={`Let ${who(g)} view your business (read-only) for ${g.hours} ${g.hours === 1 ? "hour" : "hours"}?`}>Approve</ActionButton>
                      <ActionButton variant="outline" action={decideSupportAccess.bind(null, slug, g.id, "decline")}>Decline</ActionButton>
                    </div>
                  )}
                  {owner && st === "approved" && (
                    <ActionButton variant="outline" action={decideSupportAccess.bind(null, slug, g.id, "revoke")} confirm="End support access now?">End access now</ActionButton>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}
