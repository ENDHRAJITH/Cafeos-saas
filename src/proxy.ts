import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { resolveHost } from "@/domain/tenancy/host";
import { resolveTenantByHostname, resolveTenantBySlug } from "@/lib/tenancy/resolve";

/**
 * Proxy (formerly middleware) responsibilities:
 *  1. Route tenant hosts (cafe-a.cafeos.com, custom domains) onto /t/{slug}/…
 *  2. Refresh the Supabase session cookie for the project the path belongs to
 *     (control plane for /platform, the tenant's data plane for /t/{slug}).
 *  3. Security headers.
 *
 * It is NOT the authorization boundary: every page, server action and route
 * handler re-checks the user and tenant on the server.
 */
const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
  "Content-Security-Policy": contentSecurityPolicy(),
  "Cross-Origin-Opener-Policy": "same-origin",
};

/**
 * The browser only ever talks to this app (Supabase, Claude, Cloudinary and
 * WhatsApp gateways are called from the server), so connect/form/frame stay
 * on 'self'. script-src keeps 'unsafe-inline' because the App Router streams
 * inline bootstrap scripts and cached pages can't carry a per-request nonce;
 * the rest of the policy (no third-party script origins, no framing, no
 * plugins, no foreign form targets or base URLs) still applies.
 */
function contentSecurityPolicy(): string {
  const dev = process.env.NODE_ENV !== "production";
  const https = (process.env.APP_URL ?? "").startsWith("https://");
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    // Menu photos come from Cloudinary or a business's own storage URL.
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src 'self'${dev ? " ws: http://localhost:*" : ""}`,
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "manifest-src 'self'",
    "worker-src 'self' blob:",
    ...(https ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

function withHeaders(res: NextResponse) {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.headers.set(k, v);
  return res;
}

async function refreshSession(req: NextRequest, res: NextResponse, url: string, anonKey: string) {
  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll: () => req.cookies.getAll(),
      setAll: (toSet) => {
        toSet.forEach(({ name, value }) => req.cookies.set(name, value));
        toSet.forEach(({ name, value, options }) => res.cookies.set(name, value, options));
      },
    },
  });
  // Validates and, when needed, refreshes the access token.
  await supabase.auth.getUser();
}

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const host = resolveHost(req.headers.get("host"), process.env.PLATFORM_ROOT_DOMAIN ?? "localhost:3000");
  const dedicated = Boolean(process.env.DEDICATED_TENANT_ID);

  // 1. Host-based tenant routing
  let tenantSlug: string | null = null;
  let rewriteTo: URL | null = null;
  try {
    if (dedicated) {
      tenantSlug = process.env.DEDICATED_TENANT_SLUG ?? null;
    } else if (host.kind === "subdomain") {
      tenantSlug = host.slug;
    } else if (host.kind === "custom") {
      tenantSlug = (await resolveTenantByHostname(host.hostname))?.slug ?? null;
      if (!tenantSlug) return withHeaders(new NextResponse("Unknown domain", { status: 404 }));
    }
  } catch {
    return withHeaders(new NextResponse("Service temporarily unavailable", { status: 503 }));
  }

  if (tenantSlug && (host.kind !== "platform" || dedicated)) {
    if (pathname.startsWith("/platform") || pathname === "/register") {
      return withHeaders(new NextResponse("Not found", { status: 404 }));
    }
    // A tenant host serves only its own tenant: /t/<another-slug>/… and /order/<another-slug>/… are not reachable here.
    if ((pathname.startsWith("/t/") || pathname.startsWith("/order/")) && pathname.split("/")[2] !== tenantSlug) {
      return withHeaders(new NextResponse("Not found", { status: 404 }));
    }
    if (!pathname.startsWith("/t/") && !pathname.startsWith("/order/") && !pathname.startsWith("/api/")) {
      rewriteTo = req.nextUrl.clone();
      rewriteTo.pathname = `/t/${tenantSlug}${pathname === "/" ? "" : pathname}`;
    }
  }

  const res = rewriteTo ? NextResponse.rewrite(rewriteTo) : NextResponse.next({ request: req });

  // 2. Session refresh for the relevant Supabase project
  const effectivePath = rewriteTo?.pathname ?? pathname;
  try {
    if (effectivePath.startsWith("/platform") && !dedicated) {
      const url = process.env.CONTROL_PLANE_SUPABASE_URL;
      const key = process.env.CONTROL_PLANE_SUPABASE_ANON_KEY;
      if (url && key) await refreshSession(req, res, url, key);
    } else {
      const m = /^\/t\/([a-z0-9-]+)/.exec(effectivePath);
      if (m) {
        const tenant = await resolveTenantBySlug(m[1]);
        if (tenant?.dataPlane) await refreshSession(req, res, tenant.dataPlane.url, tenant.dataPlane.anonKey);
      }
    }
  } catch (err) {
    // A refresh failure must not take the site down; the page's own auth check will redirect.
    console.error(JSON.stringify({ level: "warn", msg: "session refresh failed", path: effectivePath, error: String(err) }));
  }

  return withHeaders(res);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
