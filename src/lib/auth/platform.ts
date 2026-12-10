import "server-only";
import { redirect } from "next/navigation";
import { controlPlaneSession } from "@/lib/supabase/control-plane";

export type PlatformRole = "super_admin" | "platform_admin" | "support" | "billing";
export type PlatformUser = { id: string; email: string; fullName: string | null; role: PlatformRole };

export class AuthorizationError extends Error {
  constructor(message = "You are not allowed to perform this action.") {
    super(message);
    this.name = "AuthorizationError";
  }
}

/**
 * Data Access Layer for SaaS staff. getUser() validates the JWT with Supabase
 * Auth (not just the cookie), then the platform_users row decides the role.
 */
export async function getPlatformUser(): Promise<PlatformUser | null> {
  const supabase = await controlPlaneSession();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data } = await supabase
    .from("platform_users").select("id, email, full_name, role, is_active")
    .eq("id", user.id).maybeSingle<{ id: string; email: string; full_name: string | null; role: PlatformRole; is_active: boolean }>();
  if (!data || !data.is_active) return null;
  return { id: data.id, email: data.email, fullName: data.full_name, role: data.role };
}

/** For pages: redirects to login when unauthenticated or not a platform user. */
export async function requirePlatformUser(roles?: PlatformRole[]): Promise<PlatformUser> {
  const user = await getPlatformUser();
  if (!user) redirect("/platform/login");
  if (roles && !roles.includes(user.role)) redirect("/platform?denied=1");
  return user;
}

/** For server actions / route handlers: throws instead of redirecting. */
export async function assertPlatformRole(roles: PlatformRole[]): Promise<PlatformUser> {
  const user = await getPlatformUser();
  if (!user || !roles.includes(user.role)) throw new AuthorizationError();
  return user;
}
