"use server";

import { ActionError, check, tenantAction } from "@/lib/tenant-action";
import { fieldErrors, formToObject, type FormState } from "@/lib/validation/tenant";
import { dayCloseSchema } from "@/lib/validation/management";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Closes a branch's business day. Totals are computed by the database; only the cash count comes from the form. */
export async function closeDay(slug: string, branchId: string, date: string, _prev: FormState, fd: FormData): Promise<FormState> {
  if (!DATE_RE.test(date)) return { ok: false, message: "Choose a valid date." };
  const raw = formToObject(fd);
  const parsed = dayCloseSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  return tenantAction(slug, "pos.close_day", async (ctx) => {
    const res = await ctx.db.rpc("close_business_day", {
      p_branch: branchId, p_date: date, p_opening_float_minor: v.openingFloat, p_counted_cash_minor: v.countedCash, p_notes: v.notes,
    });
    if (res.error?.code === "23505") throw new ActionError("This day is already closed.");
    if (res.error?.code === "23514") throw new ActionError("A future day can't be closed.");
    check(res);
    return "Day closed.";
  });
}
