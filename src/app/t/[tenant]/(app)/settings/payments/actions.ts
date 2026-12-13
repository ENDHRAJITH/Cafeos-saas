"use server";

import { z } from "zod";
import { ActionError, check, tenantAction } from "@/lib/tenant-action";
import { dataPlaneAdmin } from "@/lib/tenancy/resolve";
import { rateLimit } from "@/lib/rate-limit";
import { canStoreSecrets, deleteIntegrationSecret, getIntegrationSecret, putIntegrationSecret } from "@/lib/integrations/secrets";
import { APP_ID_RE, CASHFREE_SECRET_NAME } from "@/domain/payments/cashfree";
import { testCredentials } from "@/lib/payments/cashfree";
import { fieldErrors, formToObject, type FormState } from "@/lib/validation/tenant";
import { paymentSettingsSchema } from "@/lib/validation/management";

export async function savePaymentSettings(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd, { booleans: ["upiEnabled"] });
  const parsed = paymentSettingsSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  return tenantAction(slug, "settings.manage", async (ctx) => {
    // RLS (settings.manage) authorizes the write again in the database.
    check(await ctx.db.from("payment_settings").upsert({
      tenant_id: ctx.tenant.id,
      upi_enabled: v.upiEnabled,
      upi_vpa: v.upiVpa || null,
      upi_payee_name: v.upiPayeeName || null,
    }, { onConflict: "tenant_id" }).select("tenant_id").single());
    return v.upiEnabled ? "UPI payments are on." : "Payment settings saved.";
  });
}

const cashfreeSchema = z.object({
  environment: z.enum(["sandbox", "production"], { message: "Choose Test or Live" }),
  appId: z.string().trim().regex(APP_ID_RE, "Enter the App ID from your Cashfree dashboard"),
  secret: z.string().trim().max(300, "That key is too long").refine((s) => s === "" || /^[A-Za-z0-9_.-]{10,300}$/.test(s), "Enter the Secret Key from your Cashfree dashboard"),
});

/**
 * Saves the business's own Cashfree App ID + Secret Key after testing them
 * with Cashfree. The secret is encrypted before it reaches the database and is
 * never sent back to the browser (not even on a validation error).
 */
export async function saveCashfreeKeys(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = { environment: String(fd.get("environment") ?? ""), appId: String(fd.get("appId") ?? ""), secret: String(fd.get("secret") ?? "") };
  const values = { environment: raw.environment, appId: raw.appId };
  const parsed = cashfreeSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values };
  const v = parsed.data;
  const out = await tenantAction(slug, "settings.manage", async (ctx) => {
    if (!ctx.tenant.dataPlane) throw new ActionError("Payment settings are unavailable right now.");
    if (!canStoreSecrets()) throw new ActionError("This deployment can't store payment keys yet (SECRETS_ENCRYPTION_KEY is not set). Ask your administrator.");
    if (!(await rateLimit(`cf-keys:${ctx.tenant.id}`, 10, 600))) throw new ActionError("Too many tries. Wait a few minutes.");
    const admin = await dataPlaneAdmin(ctx.tenant.dataPlane);
    const secret = v.secret || (await getIntegrationSecret(admin, ctx.tenant.id, CASHFREE_SECRET_NAME));
    if (!secret) throw new ActionError("Enter the Secret Key.", { secret: ["Enter the Secret Key"] });

    const test = await testCredentials({ appId: v.appId, secret, environment: v.environment });
    if (!test.ok) throw new ActionError(test.message);
    if (v.secret) await putIntegrationSecret(admin, ctx.tenant.id, CASHFREE_SECRET_NAME, v.secret);
    const { error } = await admin.rpc("set_cashfree_credentials", {
      p_tenant: ctx.tenant.id, p_app_id: v.appId, p_environment: v.environment, p_actor: ctx.userId,
    });
    if (error) throw new ActionError("The keys work, but saving them failed. Please try again.");
    return `Cashfree accepted these ${v.environment === "sandbox" ? "Test" : "Live"} keys. They are saved.`;
  });
  // Keep what was typed (except the secret) when the keys didn't work.
  return out.ok ? out : { ...out, values };
}

/** Switches online payments on or off (the database refuses "on" until keys were tested). */
export async function setCashfreeEnabled(slug: string, enabled: boolean, _prev: FormState, _fd: FormData): Promise<FormState> {
  return tenantAction(slug, "settings.manage", async (ctx) => {
    // A plain update: the settings row exists once keys were saved (an upsert
    // would be checked as a fresh insert without keys and always refused).
    const { data, error } = await ctx.db.from("payment_settings")
      .update({ cashfree_enabled: enabled }).eq("tenant_id", ctx.tenant.id).select("tenant_id");
    if (error?.code === "23514" || (!error && enabled && (data ?? []).length === 0)) throw new ActionError("Save and test your Cashfree keys first.");
    check({ error });
    return enabled ? "Online payments are on. Customers see “Pay online” on their order." : "Online payments are off.";
  });
}

/** Deletes the stored Cashfree keys and switches online payments off. */
export async function removeCashfreeKeys(slug: string, _prev: FormState, _fd: FormData): Promise<FormState> {
  return tenantAction(slug, "settings.manage", async (ctx) => {
    if (!ctx.tenant.dataPlane) throw new ActionError("Payment settings are unavailable right now.");
    const admin = await dataPlaneAdmin(ctx.tenant.dataPlane);
    const { error } = await admin.rpc("clear_cashfree_credentials", { p_tenant: ctx.tenant.id, p_actor: ctx.userId });
    if (error) throw new ActionError("Could not remove the keys. Please try again.");
    await deleteIntegrationSecret(admin, ctx.tenant.id, CASHFREE_SECRET_NAME);
    return "Cashfree keys removed. Online payments are off.";
  });
}
