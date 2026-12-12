"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { assertPlatformRole } from "@/lib/auth/platform";
import { auditPlatform } from "@/lib/audit";
import { controlPlaneAdmin } from "@/lib/supabase/control-plane";
import { SUPPORT_ROLES, supportHint } from "@/lib/support/access";
import type { FormState } from "@/lib/validation/tenant";


const requestSchema = z.object({
  reason: z.string().trim().min(10, "At least 10 characters").max(500),
  hours: z.coerce.number().int().min(1).max(24),
});

/** Asks the business owner for time-limited, read-only access. Nothing is visible until they approve. */
export async function requestSupportAccess(tenantId: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const user = await assertPlatformRole([...SUPPORT_ROLES]);
  if (!z.uuid().safeParse(tenantId).success) return { ok: false, message: "Invalid tenant" };
  const parsed = requestSchema.safeParse({ reason: fd.get("reason"), hours: fd.get("hours") });
  if (!parsed.success) return { ok: false, errors: z.flattenError(parsed.error).fieldErrors as Record<string, string[]> };
  const { data, error } = await controlPlaneAdmin().rpc("cp_request_support_access", {
    p_tenant: tenantId, p_user: user.id, p_reason: parsed.data.reason, p_hours: parsed.data.hours,
  });
  if (error) return { ok: false, message: supportHint(error.hint) };
  await auditPlatform({
    actorId: user.id, actorType: "platform_user", action: "support.access_requested", targetType: "support_access_grant",
    targetId: data as string, tenantId, metadata: { hours: parsed.data.hours, reason: parsed.data.reason },
  });
  revalidatePath(`/platform/tenants/${tenantId}`);
  return { ok: true, message: "Request sent. The business owner sees it in Settings → Support access." };
}

/** Withdraws a request or ends live access early. Staff can only end their own. */
export async function endSupportAccess(tenantId: string, grantId: string): Promise<FormState> {
  const user = await assertPlatformRole([...SUPPORT_ROLES]);
  if (!z.uuid().safeParse(tenantId).success || !z.uuid().safeParse(grantId).success) return { ok: false, message: "Invalid request" };
  const cp = controlPlaneAdmin();
  const { data: g } = await cp.from("support_access_grants").select("platform_user_id").eq("id", grantId).eq("tenant_id", tenantId).maybeSingle();
  if (!g || g.platform_user_id !== user.id) return { ok: false, message: "You can only end your own access." };
  const { error } = await cp.rpc("cp_revoke_support_access", { p_grant: grantId, p_tenant: tenantId, p_by: `platform:${user.email}` });
  if (error) return { ok: false, message: supportHint(error.hint) };
  await auditPlatform({ actorId: user.id, actorType: "platform_user", action: "support.access_ended", targetType: "support_access_grant", targetId: grantId, tenantId });
  revalidatePath(`/platform/tenants/${tenantId}`);
  return { ok: true, message: "Access ended." };
}
