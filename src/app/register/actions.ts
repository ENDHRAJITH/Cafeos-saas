"use server";

import { controlPlaneAdmin } from "@/lib/supabase/control-plane";
import { rateLimit } from "@/lib/rate-limit";
import { auditPlatform, requestMeta } from "@/lib/audit";
import { fieldErrors, formToObject, registrationSchema, type FormState } from "@/lib/validation/tenant";

const TERMS_VERSION = "2026-12-01";

/**
 * Public tenant registration. Creates a tenant in `pending_approval`; nothing is
 * provisioned until a Super Admin approves it. Spam controls: honeypot field,
 * per-IP and per-email rate limits (shared across instances), server-side validation.
 */
export async function registerTenant(_prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd);
  const parsed = registrationSchema.safeParse(raw);
  const values = { ...raw, acceptTerms: undefined, website: undefined };
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values };
  const input = parsed.data;

  const meta = await requestMeta();
  const [ipOk, emailOk] = await Promise.all([
    rateLimit(`register:ip:${meta.ip ?? "unknown"}`, 5, 3600),
    rateLimit(`register:email:${input.ownerEmail}`, 3, 86400),
  ]);
  if (!ipOk || !emailOk) {
    return { ok: false, message: "Too many registration attempts. Please try again later.", values };
  }

  const cp = controlPlaneAdmin();
  const { data: plan } = await cp.from("subscription_plans").select("id, price_monthly_minor, price_annual_minor")
    .eq("code", input.planCode).eq("is_public", true).eq("is_active", true).maybeSingle();
  if (!plan) return { ok: false, errors: { planCode: ["Choose an available plan"] }, values };
  const price = input.billingCycle === "annual" ? plan.price_annual_minor : plan.price_monthly_minor;
  if (price === null) return { ok: false, errors: { billingCycle: ["This plan is not offered with that billing cycle"] }, values };

  const { data: tenant, error } = await cp.from("tenants").insert({
    slug: input.slug,
    display_name: input.businessName,
    business_type: input.businessType,
    city: input.city,
    owner_name: input.ownerName,
    owner_email: input.ownerEmail,
    owner_phone: input.ownerPhone,
    requested_plan_id: plan.id,
    requested_billing_cycle: input.billingCycle,
    registration_meta: { ip: meta.ip, user_agent: meta.userAgent, terms_version: TERMS_VERSION, accepted_at: new Date().toISOString() },
  }).select("id").single();

  if (error) {
    if (error.code === "23505") return { ok: false, errors: { slug: ["This web address is already taken"] }, values };
    if (error.code === "23514" && /reserved/.test(error.message)) return { ok: false, errors: { slug: ["This web address is reserved"] }, values };
    console.error(JSON.stringify({ level: "error", msg: "registration insert failed", code: error.code, error: error.message }));
    return { ok: false, message: "We couldn't submit your registration. Please try again.", values };
  }

  await auditPlatform({ actorId: null, actorType: "anonymous", action: "tenant.registered", targetType: "tenant", targetId: tenant.id, tenantId: tenant.id });
  return { ok: true, message: input.ownerEmail };
}

export async function checkSlugAvailable(slug: string): Promise<"available" | "taken" | "invalid"> {
  if (!/^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$/.test(slug)) return "invalid";
  if (!(await rateLimit(`slugcheck:${(await requestMeta()).ip ?? "unknown"}`, 60, 60))) return "invalid";
  const cp = controlPlaneAdmin();
  const [{ count: taken }, { count: reserved }] = await Promise.all([
    cp.from("tenants").select("id", { count: "exact", head: true }).eq("slug", slug),
    cp.from("reserved_slugs").select("slug", { count: "exact", head: true }).eq("slug", slug),
  ]);
  return (taken ?? 0) + (reserved ?? 0) > 0 ? "taken" : "available";
}
