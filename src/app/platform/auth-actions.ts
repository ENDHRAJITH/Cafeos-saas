"use server";

import { emailField } from "@/lib/validation/tenant";

import { redirect } from "next/navigation";
import { z } from "zod";
import { controlPlaneSession } from "@/lib/supabase/control-plane";
import { rateLimit } from "@/lib/rate-limit";
import { auditPlatform, requestMeta } from "@/lib/audit";
import type { FormState } from "@/lib/validation/tenant";

const loginSchema = z.object({ email: emailField(), password: z.string().min(8).max(200) });

export async function platformSignIn(_prev: FormState, fd: FormData): Promise<FormState> {
  const parsed = loginSchema.safeParse({ email: fd.get("email"), password: fd.get("password") });
  if (!parsed.success) return { ok: false, message: "Enter your email and password." };
  const { email, password } = parsed.data;

  const meta = await requestMeta();
  if (!(await rateLimit(`platform-login:${meta.ip ?? "unknown"}:${email}`, 10, 900))) {
    return { ok: false, message: "Too many attempts. Try again in 15 minutes." };
  }

  const supabase = await controlPlaneSession();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  // Same message for unknown user and wrong password (no account enumeration).
  if (error || !data.user) return { ok: false, message: "Invalid email or password." };

  const { data: pu } = await supabase.from("platform_users").select("id, is_active").eq("id", data.user.id).maybeSingle();
  if (!pu?.is_active) {
    await supabase.auth.signOut();
    await auditPlatform({ actorId: data.user.id, actorType: "anonymous", action: "platform.login_denied" });
    return { ok: false, message: "Invalid email or password." };
  }
  await auditPlatform({ actorId: data.user.id, actorType: "platform_user", action: "platform.login" });
  // /platform sends the session on to the authenticator step when MFA is still needed.
  redirect("/platform");
}

export async function platformSignOut() {
  const supabase = await controlPlaneSession();
  await supabase.auth.signOut();
  redirect("/platform/login");
}
