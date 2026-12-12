"use server";

import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { assertPlatformRole, AuthorizationError } from "@/lib/auth/platform";
import { controlPlaneAdmin, controlPlaneSession } from "@/lib/supabase/control-plane";
import { auditPlatform } from "@/lib/audit";
import { runBillingWorker, syncChanged } from "@/lib/billing/worker";
import { PAYMENT_METHODS } from "@/domain/billing/billing";
import { fieldErrors, formToObject, type FormState } from "@/lib/validation/tenant";

const BILLING = ["super_admin", "billing"] as const;
const uuid = z.uuid();

function syncSoon() {
  // Data planes learn about restored / changed subscriptions right after the response.
  after(async () => {
    try { await syncChanged(Date.now() + 30_000); } catch (err) {
      console.error(JSON.stringify({ level: "error", msg: "post-action sync failed", error: String(err) }));
    }
  });
}

async function guard<T>(fn: () => Promise<T>): Promise<T | FormState> {
  try { return await fn(); } catch (err) {
    if (err instanceof AuthorizationError) return { ok: false, message: err.message };
    throw err;
  }
}

const paidSchema = z.object({
  method: z.enum(Object.keys(PAYMENT_METHODS) as [keyof typeof PAYMENT_METHODS]),
  reference: z.string().trim().min(3, "Enter the bank/UPI reference so the payment can be traced").max(120),
  paidOn: z.iso.date("Choose the date the money arrived"),
});

export async function markInvoicePaid(invoiceId: string, _prev: FormState, fd: FormData): Promise<FormState> {
  return guard(async () => {
    const user = await assertPlatformRole([...BILLING]);
    if (!uuid.safeParse(invoiceId).success) return { ok: false, message: "Invalid invoice" };
    const raw = formToObject(fd);
    const p = paidSchema.safeParse(raw);
    if (!p.success) return { ok: false, errors: fieldErrors(p.error), values: raw };
    const paidAt = new Date(`${p.data.paidOn}T12:00:00+05:30`).toISOString();
    const { data, error } = await controlPlaneAdmin().rpc("cp_mark_invoice_paid", {
      p_invoice: invoiceId, p_method: p.data.method, p_reference: p.data.reference, p_actor: user.id, p_paid_at: paidAt,
    });
    if (error) return { ok: false, message: error.hint === "invoice_not_open" ? "This invoice is not open any more." : error.hint === "bad_date" ? "The payment date can't be in the future." : "Could not record the payment." };
    const r = data as { tenant_id: string; restored: boolean };
    await auditPlatform({ actorId: user.id, actorType: "platform_user", action: "invoice.paid", targetType: "platform_invoice", targetId: invoiceId,
      tenantId: r.tenant_id, metadata: { method: p.data.method, reference: p.data.reference, restored: r.restored } });
    if (r.restored) syncSoon();
    revalidatePath("/platform", "layout");
    return { ok: true, message: r.restored ? "Payment recorded. The workspace is being restored." : "Payment recorded." };
  }) as Promise<FormState>;
}

export async function voidInvoice(invoiceId: string, _prev: FormState, fd: FormData): Promise<FormState> {
  return guard(async () => {
    const user = await assertPlatformRole([...BILLING]);
    if (!uuid.safeParse(invoiceId).success) return { ok: false, message: "Invalid invoice" };
    const reason = String(fd.get("reason") ?? "").trim();
    if (reason.length < 3 || reason.length > 300) return { ok: false, errors: { reason: ["Give a reason (3–300 characters)"] } };
    const { data, error } = await controlPlaneAdmin().rpc("cp_void_invoice", { p_invoice: invoiceId, p_reason: reason, p_actor: user.id });
    if (error) return { ok: false, message: error.hint === "invoice_not_open" ? "Only open invoices can be voided." : "Could not void the invoice." };
    const r = data as { tenant_id: string; restored: boolean };
    await auditPlatform({ actorId: user.id, actorType: "platform_user", action: "invoice.void", targetType: "platform_invoice", targetId: invoiceId,
      tenantId: r.tenant_id, metadata: { reason } });
    if (r.restored) syncSoon();
    revalidatePath("/platform", "layout");
    return { ok: true, message: "Invoice voided." };
  }) as Promise<FormState>;
}

const planChange = z.object({ planId: z.uuid("Choose a plan"), cycle: z.enum(["monthly", "annual"]) });

export async function changeTenantPlan(tenantId: string, _prev: FormState, fd: FormData): Promise<FormState> {
  return guard(async () => {
    const user = await assertPlatformRole([...BILLING]);
    if (!uuid.safeParse(tenantId).success) return { ok: false, message: "Invalid tenant" };
    const raw = formToObject(fd);
    const p = planChange.safeParse(raw);
    if (!p.success) return { ok: false, errors: fieldErrors(p.error), values: raw };
    const { error } = await controlPlaneAdmin().rpc("cp_change_plan", { p_tenant: tenantId, p_plan: p.data.planId, p_cycle: p.data.cycle });
    if (error) {
      const msg: Record<string, string> = { plan_inactive: "That plan is not active.", no_price: `That plan has no ${p.data.cycle} price.`, no_subscription: "This tenant has no live subscription to change." };
      return { ok: false, message: msg[error.hint ?? ""] ?? "Could not change the plan." };
    }
    await auditPlatform({ actorId: user.id, actorType: "platform_user", action: "subscription.plan_changed", targetType: "tenant", targetId: tenantId,
      tenantId, metadata: { plan_id: p.data.planId, cycle: p.data.cycle } });
    syncSoon();
    revalidatePath("/platform", "layout");
    return { ok: true, message: "Plan changed. Features update now; the new price applies from the next invoice." };
  }) as Promise<FormState>;
}

const settingsSchema = z.object({
  sellerName: z.string().trim().min(2).max(120),
  sellerAddress: z.string().trim().max(500),
  sellerGstin: z.string().trim().toUpperCase().refine((v) => v === "" || /^[0-9A-Z]{15}$/.test(v), "GSTIN has 15 letters/digits"),
  supportEmail: z.union([z.literal(""), z.email("Enter a valid email")]),
  invoicePrefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,10}$/, "2–10 letters or digits"),
  taxPercent: z.coerce.number().min(0).max(50),
  taxLabel: z.string().trim().min(1).max(20),
  invoiceDueDays: z.coerce.number().int().min(0).max(60),
  paymentInstructions: z.string().trim().max(2000),
});

export async function saveBillingSettings(_prev: FormState, fd: FormData): Promise<FormState> {
  return guard(async () => {
    const user = await assertPlatformRole([...BILLING]);
    const raw = formToObject(fd);
    const p = settingsSchema.safeParse(raw);
    if (!p.success) return { ok: false, errors: fieldErrors(p.error), values: raw };
    const v = p.data;
    // Session client: RLS re-checks super_admin / billing.
    const db = await controlPlaneSession();
    const { data, error } = await db.from("platform_settings").update({
      seller_name: v.sellerName, seller_address: v.sellerAddress || null, seller_gstin: v.sellerGstin || null,
      support_email: v.supportEmail || null, invoice_prefix: v.invoicePrefix, tax_bps: Math.round(v.taxPercent * 100),
      tax_label: v.taxLabel, invoice_due_days: v.invoiceDueDays, payment_instructions: v.paymentInstructions || null, updated_by: user.id,
    }).eq("id", true).select("id");
    if (error || !data?.length) return { ok: false, message: "Could not save the settings.", values: raw };
    await auditPlatform({ actorId: user.id, actorType: "platform_user", action: "billing.settings_saved", targetType: "platform_settings",
      metadata: { tax_bps: Math.round(v.taxPercent * 100), invoice_prefix: v.invoicePrefix } });
    revalidatePath("/platform/billing", "layout");
    return { ok: true, message: "Billing settings saved. They apply to new invoices." };
  }) as Promise<FormState>;
}

export async function runBillingNow(): Promise<FormState> {
  return guard(async () => {
    const user = await assertPlatformRole([...BILLING]);
    const r = await runBillingWorker({ budgetMs: 40_000 });
    await auditPlatform({ actorId: user.id, actorType: "platform_user", action: "billing.run", targetType: "platform", metadata: r });
    revalidatePath("/platform", "layout");
    const b = r.billing;
    return { ok: true, message: `Billing run: ${b.invoices_issued ?? 0} invoices issued, ${b.overdue ?? 0} overdue, ${b.limited ?? 0} limited; ${r.emailsSent} emails sent${r.emailsSkipped ? `, ${r.emailsSkipped} not sent (email not configured)` : ""}; usage for ${r.usage} tenants.` };
  }) as Promise<FormState>;
}
