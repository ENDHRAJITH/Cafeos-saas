"use server";

import { emailField } from "@/lib/validation/tenant";

import { redirect } from "next/navigation";
import { z } from "zod";
import { dataPlaneSession } from "@/lib/supabase/data-plane";
import { isTenantOperational, resolveTenantBySlug } from "@/lib/tenancy/resolve";
import { rateLimit } from "@/lib/rate-limit";
import { requestMeta } from "@/lib/audit";
import { env } from "@/lib/env";
import type { FormState } from "@/lib/validation/tenant";

const loginSchema = z.object({ email: emailField(), password: z.string().min(8).max(200) });
const GENERIC = "Invalid email or password.";

async function operationalTenant(slug: string) {
  const tenant = await resolveTenantBySlug(slug);
  if (!tenant || !isTenantOperational(tenant) || !tenant.dataPlane) return null;
  return tenant as typeof tenant & { dataPlane: NonNullable<typeof tenant.dataPlane> };
}

export async function tenantSignIn(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const parsed = loginSchema.safeParse({ email: fd.get("email"), password: fd.get("password") });
  if (!parsed.success) return { ok: false, message: "Enter your email and password." };
  const tenant = await operationalTenant(slug);
  if (!tenant) return { ok: false, message: "This workspace is not available." };

  const meta = await requestMeta();
  if (!(await rateLimit(`tenant-login:${tenant.id}:${meta.ip ?? "unknown"}:${parsed.data.email}`, 10, 900))) {
    return { ok: false, message: "Too many attempts. Try again in 15 minutes." };
  }

  const db = await dataPlaneSession(tenant.dataPlane);
  const { data, error } = await db.auth.signInWithPassword(parsed.data);
  if (error || !data.user) return { ok: false, message: GENERIC };

  // Shared pools hold users of many cafes: a valid password is not enough, the
  // user must be an active member of THIS tenant (RLS returns only own row).
  // A pending invitation is accepted by signing in with an existing account.
  await db.rpc("accept_staff_invite", { p_tenant_id: tenant.id });
  const { data: staff } = await db.from("staff_profiles").select("id")
    .eq("tenant_id", tenant.id).eq("user_id", data.user.id).eq("status", "active").maybeSingle();
  if (!staff) {
    await db.auth.signOut();
    return { ok: false, message: GENERIC };
  }
  redirect(`/t/${slug}`);
}

export async function tenantSignOut(slug: string) {
  const tenant = await operationalTenant(slug);
  if (tenant) await (await dataPlaneSession(tenant.dataPlane)).auth.signOut();
  redirect(`/t/${slug}/login`);
}

export async function requestPasswordReset(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const email = emailField().safeParse(String(fd.get("email") ?? ""));
  if (!email.success) return { ok: false, message: "Enter a valid email." };
  const tenant = await operationalTenant(slug);
  const done: FormState = { ok: true, message: "If an account exists for that email, a reset link is on its way." };
  if (!tenant) return done;
  if (!(await rateLimit(`reset:${tenant.id}:${email.data}`, 3, 3600))) return done;
  const db = await dataPlaneSession(tenant.dataPlane);
  await db.auth.resetPasswordForEmail(email.data, { redirectTo: `${env().APP_URL}/t/${slug}` });
  return done; // identical response whether or not the account exists
}

const passwordSchema = z.object({
  password: z.string().min(10, "Use at least 10 characters").max(200)
    .regex(/[A-Za-z]/, "Include a letter").regex(/[0-9]/, "Include a number"),
  confirm: z.string(),
}).refine((v) => v.password === v.confirm, { message: "Passwords do not match", path: ["confirm"] });

export async function setPassword(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const parsed = passwordSchema.safeParse({ password: fd.get("password"), confirm: fd.get("confirm") });
  if (!parsed.success) return { ok: false, errors: z.flattenError(parsed.error).fieldErrors as Record<string, string[]> };
  const tenant = await operationalTenant(slug);
  if (!tenant) return { ok: false, message: "This workspace is not available." };
  const db = await dataPlaneSession(tenant.dataPlane);
  const { data: { user } } = await db.auth.getUser();
  if (!user) return { ok: false, message: "Your link has expired. Request a new one." };
  const { error } = await db.auth.updateUser({ password: parsed.data.password });
  if (error) return { ok: false, message: error.message };
  redirect(`/t/${slug}`);
}
