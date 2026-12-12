"use server";

import { z } from "zod";
import { ActionError, check, tenantAction } from "@/lib/tenant-action";
import { fieldErrors, formToObject, type FormState } from "@/lib/validation/tenant";
import { expenseCategorySchema, expenseSchema } from "@/lib/validation/inventory";

const id = z.uuid();

export async function saveExpense(slug: string, expenseId: string | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd);
  const parsed = expenseSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  if (expenseId && !id.safeParse(expenseId).success) return { ok: false, message: "Unknown expense." };
  const v = parsed.data;
  const res = await tenantAction(slug, "expenses.manage", async (ctx) => {
    if (v.branchId && ctx.branchIds && !ctx.branchIds.includes(v.branchId)) throw new ActionError("You can't record expenses for that branch.");
    if (!v.branchId && ctx.branchIds) throw new ActionError("Choose your branch.");
    const row = {
      category_id: v.categoryId, branch_id: v.branchId, amount_minor: v.amount, tax_minor: v.tax ?? 0, expense_date: v.expenseDate,
      payee: v.payee, description: v.description, reference: v.reference, payment_status: v.paymentStatus,
      payment_method: v.paymentStatus === "unpaid" ? null : v.paymentMethod, paid_on: v.paymentStatus === "paid" ? v.expenseDate : null,
    };
    if (expenseId) {
      check(await ctx.db.from("expenses").update(row).eq("tenant_id", ctx.tenant.id).eq("id", expenseId).is("deleted_at", null).select("id").single());
      return "Expense saved.";
    }
    check(await ctx.db.from("expenses").insert({ ...row, tenant_id: ctx.tenant.id, created_by: ctx.userId }).select("id").single());
    return "Expense recorded.";
  });
  return res.ok ? res : { ...res, values: raw };
}

export async function deleteExpense(slug: string, expenseId: string): Promise<FormState> {
  return tenantAction(slug, "expenses.manage", async (ctx) => {
    check(await ctx.db.from("expenses").update({ deleted_at: new Date().toISOString() }).eq("tenant_id", ctx.tenant.id).eq("id", expenseId).select("id").single());
    return "Expense deleted.";
  });
}

export async function saveExpenseCategory(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd);
  const parsed = expenseCategorySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const code = parsed.data.name.toLowerCase().replace(/[^a-z]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "other";
  return tenantAction(slug, "expenses.manage", async (ctx) => {
    check(await ctx.db.from("expense_categories").insert({ tenant_id: ctx.tenant.id, code: code.length < 2 ? `${code}_x` : code, name: parsed.data.name, cost_class: parsed.data.costClass })
      .select("id").single(), "A category with that name already exists.");
    return `Category ${parsed.data.name} added.`;
  });
}
