import { Badge, type BadgeTone } from "@/components/ui/badge";

const TENANT: Record<string, [string, BadgeTone]> = {
  pending_approval: ["Pending approval", "warning"],
  approved: ["Approved", "info"],
  provisioning: ["Provisioning", "info"],
  active: ["Active", "success"],
  suspended: ["Suspended", "danger"],
  rejected: ["Rejected", "neutral"],
  provisioning_failed: ["Provisioning failed", "danger"],
  cancelled: ["Cancelled", "neutral"],
};

const JOB: Record<string, [string, BadgeTone]> = {
  pending: ["Pending", "neutral"],
  in_progress: ["In progress", "info"],
  database_created: ["Database created", "info"],
  migrations_completed: ["Migrations completed", "info"],
  deployment_completed: ["Deployment completed", "info"],
  active: ["Active", "success"],
  failed: ["Failed", "danger"],
};

const SUB: Record<string, [string, BadgeTone]> = {
  trialing: ["Trial", "info"],
  active: ["Active", "success"],
  past_due: ["Past due", "warning"],
  grace: ["Grace period", "warning"],
  suspended: ["Limited (unpaid)", "danger"],
  cancelled: ["Cancelled", "neutral"],
  expired: ["Expired", "neutral"],
};

const INVOICE: Record<string, [string, BadgeTone]> = {
  draft: ["Draft", "neutral"],
  open: ["Due", "warning"],
  paid: ["Paid", "success"],
  void: ["Void", "neutral"],
  uncollectible: ["Uncollectible", "danger"],
};

function make(map: Record<string, [string, BadgeTone]>) {
  return function StatusBadge({ status }: { status: string }) {
    const [label, tone] = map[status] ?? [status, "neutral" as BadgeTone];
    return <Badge tone={tone}>{label}</Badge>;
  };
}

export const TenantStatusBadge = make(TENANT);
export const JobStatusBadge = make(JOB);
export const SubscriptionStatusBadge = make(SUB);
export const InvoiceStatusBadge = make(INVOICE);
