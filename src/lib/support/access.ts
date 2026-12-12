import "server-only";
import { controlPlaneAdmin } from "@/lib/supabase/control-plane";

export type SupportGrant = {
  id: string; reason: string; hours: number; status: "requested" | "approved" | "declined" | "revoked" | "expired";
  created_at: string; starts_at: string; expires_at: string; decided_at: string | null; decided_by: string | null; revoked_at: string | null;
  platform_users: { email: string; full_name: string | null } | null;
};

const COLUMNS = "id, reason, hours, status, created_at, starts_at, expires_at, decided_at, decided_by, revoked_at, platform_users:platform_user_id ( email, full_name )";

/** Effective status: an approved grant past its end time reads as expired. */
export function grantStatus(g: Pick<SupportGrant, "status" | "expires_at">, now = new Date()): SupportGrant["status"] {
  return g.status === "approved" && new Date(g.expires_at) <= now ? "expired" : g.status;
}

/**
 * Support requests for one business. Service role, so callers must have
 * authorized the user for this tenant first (owner, or a platform role).
 */
export async function listSupportGrants(tenantId: string, opts: { platformUserId?: string; limit?: number } = {}): Promise<SupportGrant[]> {
  let q = controlPlaneAdmin().from("support_access_grants").select(COLUMNS).eq("tenant_id", tenantId);
  if (opts.platformUserId) q = q.eq("platform_user_id", opts.platformUserId);
  const { data, error } = await q.order("created_at", { ascending: false }).limit(opts.limit ?? 20).returns<SupportGrant[]>();
  if (error) throw new Error(`support access lookup failed: ${error.message}`);
  return data ?? [];
}

export async function activeSupportGrant(tenantId: string, platformUserId: string): Promise<{ id: string; reason: string; expires_at: string } | null> {
  const { data, error } = await controlPlaneAdmin().rpc("cp_active_support_grant", { p_tenant: tenantId, p_user: platformUserId });
  if (error) throw new Error(`support access check failed: ${error.message}`);
  return (data as { id: string; reason: string; expires_at: string }[] | null)?.[0] ?? null;
}

export const supportHint = (hint: string | undefined): string => ({
  reason_required: "Give a reason of at least 10 characters.",
  bad_hours: "Access can last 1 to 24 hours.",
  already_open: "There is already an open request or active access for this business.",
  not_open: "This request is no longer open.",
} as Record<string, string>)[hint ?? ""] ?? "Something went wrong. Try again.";

/** Platform roles that may ask for support access. Billing staff never see business data. */
export const SUPPORT_ROLES = ["super_admin", "platform_admin", "support"] as const;
