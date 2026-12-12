"use server";

import { check, tenantAction } from "@/lib/tenant-action";
import type { FormState } from "@/lib/validation/tenant";

/** Switches the AI assistant on or off for the business (settings.manage; checked and audited in SQL too). */
export async function setAssistantEnabled(slug: string, enabled: boolean): Promise<FormState> {
  return tenantAction(slug, "settings.manage", async (ctx) => {
    check(await ctx.db.rpc("set_assistant_enabled", { p_tenant: ctx.tenant.id, p_enabled: enabled }));
    return enabled ? "The assistant is on." : "The assistant is off.";
  });
}
