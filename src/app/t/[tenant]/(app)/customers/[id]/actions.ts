"use server";

import { z } from "zod";
import { ActionError, check, tenantAction } from "@/lib/tenant-action";
import { fieldErrors, formToObject, type FormState } from "@/lib/validation/tenant";
import { customerNoteSchema, pointsAdjustSchema } from "@/lib/validation/management";

const id = z.uuid();

export async function adjustPoints(slug: string, customerId: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd);
  const parsed = pointsAdjustSchema.safeParse(raw);
  if (!parsed.success || !id.safeParse(customerId).success) {
    return { ok: false, errors: parsed.success ? {} : fieldErrors(parsed.error), values: raw };
  }
  const { points, note } = parsed.data;
  return tenantAction(slug, "loyalty.manage", async (ctx) => {
    // The function re-checks loyalty.manage for this tenant and writes the audit entry.
    const { data, error } = await ctx.db.rpc("adjust_loyalty_points", { p_customer: customerId, p_points: points, p_note: note });
    if (error) {
      if (error.hint === "points_insufficient") throw new ActionError("The customer doesn't have that many points.");
      check({ error });
    }
    return `${points > 0 ? "Added" : "Removed"} ${Math.abs(points)} points. New balance: ${data}.`;
  });
}

export async function addCustomerNote(slug: string, customerId: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd);
  const parsed = customerNoteSchema.safeParse(raw);
  if (!parsed.success || !id.safeParse(customerId).success) {
    return { ok: false, errors: parsed.success ? {} : fieldErrors(parsed.error), values: raw };
  }
  return tenantAction(slug, "customers.manage", async (ctx) => {
    check(await ctx.db.from("customer_notes").insert({
      tenant_id: ctx.tenant.id, customer_id: customerId, body: parsed.data.body, created_by: ctx.userId,
    }));
    return "Note saved.";
  });
}
