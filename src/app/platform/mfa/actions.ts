"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { auditPlatform } from "@/lib/audit";
import { getPlatformIdentity } from "@/lib/auth/platform";
import { rateLimit } from "@/lib/rate-limit";
import { controlPlaneSession } from "@/lib/supabase/control-plane";
import type { FormState } from "@/lib/validation/tenant";

export type Enrollment = { ok: true; factorId: string; qr: string; secret: string } | { ok: false; message: string };

/** Starts adding an authenticator app. Only for a signed-in platform user who has none yet. */
export async function startMfaEnrollment(): Promise<Enrollment> {
  const id = await getPlatformIdentity();
  if (!id || id.mfa !== "enroll") return { ok: false, message: "Sign in again to set up your authenticator." };
  const supabase = await controlPlaneSession();
  // A half-finished setup from an earlier visit would block a new one with the same name.
  const { data: factors } = await supabase.auth.mfa.listFactors();
  for (const f of factors?.all ?? []) {
    if (f.factor_type === "totp" && f.status !== "verified") await supabase.auth.mfa.unenroll({ factorId: f.id });
  }
  const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: "CafeOS console", issuer: "CafeOS" });
  if (error || !data || data.type !== "totp") return { ok: false, message: "Could not start authenticator setup. Try again." };
  return { ok: true, factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret };
}

const verifySchema = z.object({ factorId: z.uuid(), code: z.string().trim().regex(/^\d{6}$/) });

export async function verifyMfa(_prev: FormState, fd: FormData): Promise<FormState> {
  const parsed = verifySchema.safeParse({ factorId: fd.get("factorId"), code: fd.get("code") });
  if (!parsed.success) return { ok: false, message: "Enter the 6-digit code from your authenticator app." };
  const id = await getPlatformIdentity();
  if (!id) redirect("/platform/login");
  if (id.mfa === "ok") redirect("/platform");
  if (!(await rateLimit(`platform-mfa:${id.user.id}`, 8, 900))) {
    return { ok: false, message: "Too many attempts. Try again in 15 minutes." };
  }
  const supabase = await controlPlaneSession();
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: parsed.data.factorId, code: parsed.data.code });
  if (error) {
    await auditPlatform({ actorId: id.user.id, actorType: "platform_user", action: "platform.mfa_failed" });
    return { ok: false, message: "That code didn't work. Check the time on your phone and try the newest code." };
  }
  await auditPlatform({
    actorId: id.user.id, actorType: "platform_user",
    action: id.mfa === "enroll" ? "platform.mfa_enrolled" : "platform.mfa_verified",
  });
  redirect("/platform");
}
