import Link from "next/link";
import { Eye, LifeBuoy } from "lucide-react";
import { ActionButton } from "@/components/action-button";
import { FormShell, SelectField, TextareaField } from "@/components/form-kit";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { PlatformUser } from "@/lib/auth/platform";
import { grantStatus, listSupportGrants, SUPPORT_ROLES } from "@/lib/support/access";
import { formatDateTime, requestTime } from "@/lib/utils";
import { endSupportAccess, requestSupportAccess } from "../support-actions";

const TONE = { requested: "warning", approved: "success", declined: "neutral", revoked: "neutral", expired: "neutral" } as const;
const LABEL = { requested: "Waiting for owner", approved: "Active", declined: "Declined", revoked: "Ended", expired: "Expired" } as const;

/** Support staff ask the owner for read-only access; nothing is visible until the owner approves. */
export async function SupportAccessCard({ tenantId, user, active }: { tenantId: string; user: PlatformUser; active: boolean }) {
  if (!(SUPPORT_ROLES as readonly string[]).includes(user.role)) return null;
  const grants = await listSupportGrants(tenantId, { platformUserId: user.id, limit: 5 });
  const now = new Date(requestTime());
  const open = grants.find((g) => ["requested", "approved"].includes(grantStatus(g, now)));
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><LifeBuoy className="size-4 text-brand-600" />Support access</CardTitle>
        <CardDescription>Read-only, time-limited, and only after the business owner approves. Every view is logged for you and for them.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {open ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-ink-100 bg-ink-50 p-3">
            <div className="space-y-1 text-sm">
              <Badge tone={TONE[grantStatus(open, now)]}>{LABEL[grantStatus(open, now)]}</Badge>
              <p className="text-ink-700">{open.reason}</p>
              <p className="text-xs text-ink-500">
                {open.status === "approved" ? `Until ${formatDateTime(open.expires_at)}` : `Asked ${formatDateTime(open.created_at)} for ${open.hours} h`}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {open.status === "approved" && (
                <Link href={`/platform/tenants/${tenantId}/support`} className={buttonVariants({ size: "sm" })}><Eye />Open support view</Link>
              )}
              <ActionButton size="sm" variant="ghost" action={endSupportAccess.bind(null, tenantId, open.id)}
                confirm={open.status === "approved" ? "End your access now?" : "Withdraw this request?"}>
                {open.status === "approved" ? "End access" : "Withdraw"}
              </ActionButton>
            </div>
          </div>
        ) : active ? (
          <FormShell action={requestSupportAccess.bind(null, tenantId)} submitLabel="Ask owner for access" pendingLabel="Sending…">
            <TextareaField name="reason" label="Why do you need access?" hint="The owner sees this exactly as written." required rows={2} />
            <SelectField name="hours" label="For how long" defaultValue="2"
              options={[1, 2, 4, 8, 24].map((h) => ({ value: String(h), label: h === 1 ? "1 hour" : `${h} hours` }))} />
          </FormShell>
        ) : (
          <p className="text-sm text-ink-500">Available once the business is active.</p>
        )}
        {grants.filter((g) => g.id !== open?.id).length > 0 && (
          <ul className="space-y-1 text-xs text-ink-500">
            {grants.filter((g) => g.id !== open?.id).map((g) => (
              <li key={g.id}>{formatDateTime(g.created_at)} · {LABEL[grantStatus(g, now)]} · {g.reason}</li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
