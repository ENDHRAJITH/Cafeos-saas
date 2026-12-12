import "server-only";
import { redirect } from "next/navigation";
import { controlPlaneSession } from "@/lib/supabase/control-plane";

export type PlatformRole = "super_admin" | "platform_admin" | "support" | "billing";
export type PlatformUser = { id: string; email: string; fullName: string | null; role: PlatformRole };
/** ok: fully signed in. enroll: must add an authenticator app. verify: must enter a code this session. */
export type MfaState = "ok" | "enroll" | "verify";

export class AuthorizationError extends Error {
  constructor(message = "You are not allowed to perform this action.") {
    super(message);
    this.name = "AuthorizationError";
  }
}

/**
 * Who is signed in to the console, and whether the session has passed MFA.
 * getUser() validates the JWT with Supabase Auth (not just the cookie). Before
 * MFA the session is aal1 and the database lets it read only its own
 * platform_users row (cp.platform_role() needs aal2), so this works either way.
 */
export async function getPlatformIdentity(): Promise<{ user: PlatformUser; mfa: MfaState } | null> {
  const supabase = await controlPlaneSession();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data } = await supabase
    .from("platform_users").select("id, email, full_name, role, is_active, mfa_required")
    .eq("id", user.id)
    .maybeSingle<{ id: string; email: string; full_name: string | null; role: PlatformRole; is_active: boolean; mfa_required: boolean }>();
  if (!data || !data.is_active) return null;
  const pu: PlatformUser = { id: data.id, email: data.email, fullName: data.full_name, role: data.role };
  if (!data.mfa_required) return { user: pu, mfa: "ok" };
  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal?.currentLevel === "aal2") return { user: pu, mfa: "ok" };
  return { user: pu, mfa: aal?.nextLevel === "aal2" ? "verify" : "enroll" };
}

/** The platform user only when the session has completed MFA (where required). */
export async function getPlatformUser(): Promise<PlatformUser | null> {
  const id = await getPlatformIdentity();
  return id?.mfa === "ok" ? id.user : null;
}

/** For pages: redirects to login, or to the MFA step, when the session isn't ready. */
export async function requirePlatformUser(roles?: PlatformRole[]): Promise<PlatformUser> {
  const id = await getPlatformIdentity();
  if (!id) redirect("/platform/login");
  if (id.mfa !== "ok") redirect("/platform/mfa");
  if (roles && !roles.includes(id.user.role)) redirect("/platform?denied=1");
  return id.user;
}

/** For server actions / route handlers: throws instead of redirecting. */
export async function assertPlatformRole(roles: PlatformRole[]): Promise<PlatformUser> {
  const user = await getPlatformUser();
  if (!user || !roles.includes(user.role)) throw new AuthorizationError();
  return user;
}
