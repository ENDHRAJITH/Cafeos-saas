import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { dataPlaneSession } from "@/lib/supabase/data-plane";
import { isTenantOperational, resolveTenantBySlug } from "@/lib/tenancy/resolve";

const TYPES: EmailOtpType[] = ["invite", "recovery", "signup", "magiclink", "email_change", "email"];

/**
 * Email link landing (invite / password recovery). The app always sends
 * redirectTo = <APP_URL>/t/<slug>, so one template per data-plane project works
 * for every tenant on it:
 *   {{ .RedirectTo }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite
 * (type=recovery for the reset template; see docs/DEPLOYMENT.md). Verifies the one-time token server-side, sets the
 * session cookie, then sends the user to choose a password.
 */
export async function GET(req: NextRequest, ctx: RouteContext<"/t/[tenant]/auth/confirm">) {
  const { tenant: slug } = await ctx.params;
  const tokenHash = req.nextUrl.searchParams.get("token_hash");
  const type = req.nextUrl.searchParams.get("type") as EmailOtpType | null;
  const fail = new URL(`/t/${slug}/login?error=link_expired`, req.url);

  const tenant = await resolveTenantBySlug(slug);
  if (!tenant || !isTenantOperational(tenant) || !tenant.dataPlane || !tokenHash || !type || !TYPES.includes(type)) {
    return NextResponse.redirect(fail);
  }
  const db = await dataPlaneSession(tenant.dataPlane);
  const { error } = await db.auth.verifyOtp({ type, token_hash: tokenHash });
  if (error) return NextResponse.redirect(fail);
  // Invitation links (and magic links sent to existing users) accept a pending
  // staff invitation for this tenant; a no-op for anyone else.
  await db.rpc("accept_staff_invite", { p_tenant_id: tenant.id });
  const next = type === "invite" || type === "recovery" ? `/t/${slug}/set-password` : `/t/${slug}`;
  return NextResponse.redirect(new URL(next, req.url));
}
