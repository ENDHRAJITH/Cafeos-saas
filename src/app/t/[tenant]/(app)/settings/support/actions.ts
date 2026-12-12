"use server";

import { z } from "zod";
import { auditPlatform } from "@/lib/audit";
import { isControlPlaneConfigured } from "@/lib/env";
import { controlPlaneAdmin } from "@/lib/supabase/control-plane";
import { supportHint } from "@/lib/support/access";
import { ActionError, tenantAction } from "@/lib/tenant-action";
import type { FormState } from "@/lib/validation/tenant";

type Decision = "approve" | "decline" | "revoke";

/**
 * The business owner decides on CafeOS support access. The grant row lives in
 * the control plane; every call is pinned to this business's id and recorded
 * in both audit logs.
 */
export async function decideSupportAccess(slug: string, grantId: string, decision: Decision): Promise<FormState> {
  return tenantAction(slug, "settings.manage", async (ctx) => {
    if (!ctx.role.isOwner) throw new ActionError("Only the business owner can decide on support access.");
    if (!isControlPlaneConfigured()) throw new ActionError("Support access isn't available on this deployment.");
    if (!z.uuid().safeParse(grantId).success || !["approve", "decline", "revoke"].includes(decision)) throw new ActionError("Invalid request.");
    const by = `owner:${ctx.email ?? ctx.displayName}`;
    const cp = controlPlaneAdmin();
    const { error } = decision === "revoke"
      ? await cp.rpc("cp_revoke_support_access", { p_grant: grantId, p_tenant: ctx.tenant.id, p_by: by })
      : await cp.rpc("cp_decide_support_access", { p_grant: grantId, p_tenant: ctx.tenant.id, p_approve: decision === "approve", p_decided_by: by });
    if (error) throw new ActionError(supportHint(error.hint));

    const action = { approve: "support.access_approved", decline: "support.access_declined", revoke: "support.access_revoked" }[decision];
    await Promise.all([
      auditPlatform({ actorId: ctx.userId, actorType: "tenant_owner", action, targetType: "support_access_grant", targetId: grantId, tenantId: ctx.tenant.id }),
      ctx.db.rpc("record_support_decision", { p_tenant: ctx.tenant.id, p_grant: grantId, p_decision: { approve: "approved", decline: "declined", revoke: "revoked" }[decision] })
        .then(({ error: e }) => { if (e) console.error(JSON.stringify({ level: "error", msg: "tenant audit write failed", error: e.message })); }),
    ]);
    return { approve: "Access approved. It ends automatically.", decline: "Request declined.", revoke: "Access ended." }[decision];
  });
}
