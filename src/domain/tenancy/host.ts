/**
 * Pure tenant routing rules (no I/O) so they can be unit-tested and shared by
 * the proxy and server code.
 *
 *  cafeos.com / www.cafeos.com      -> platform (marketing, registration, super admin)
 *  cafe-a.cafeos.com                -> tenant "cafe-a" (platform subdomain)
 *  order.cafe-a.in                  -> custom domain, resolved via tenant_domains
 *  /t/cafe-a/...  on the platform   -> tenant "cafe-a" (path-based fallback)
 */
export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$/;

export type HostResolution =
  | { kind: "platform" }
  | { kind: "subdomain"; slug: string }
  | { kind: "custom"; hostname: string };

const PLATFORM_SUBDOMAINS = new Set(["www", "app", "admin", "api"]);

export function normalizeHost(rawHost: string | null | undefined): string {
  return (rawHost ?? "").trim().toLowerCase().replace(/\.$/, "");
}

export function resolveHost(rawHost: string | null | undefined, rootDomain: string): HostResolution {
  const host = normalizeHost(rawHost);
  const root = normalizeHost(rootDomain);
  if (!host || host === root) return { kind: "platform" };

  // Local development and preview deployments are always "platform".
  const hostNoPort = host.split(":")[0];
  if (hostNoPort === "localhost" || hostNoPort === "127.0.0.1" || hostNoPort.endsWith(".vercel.app")) {
    return { kind: "platform" };
  }

  if (host.endsWith(`.${root}`)) {
    const sub = host.slice(0, -(root.length + 1));
    if (PLATFORM_SUBDOMAINS.has(sub)) return { kind: "platform" };
    if (!sub.includes(".") && SLUG_PATTERN.test(sub)) return { kind: "subdomain", slug: sub };
    return { kind: "platform" };
  }
  return { kind: "custom", hostname: hostNoPort };
}

export function isValidSlug(slug: string): boolean {
  return SLUG_PATTERN.test(slug);
}

/** Suggest a slug from a business name: "Café Mocha & Co." -> "cafe-mocha-co" */
export function slugify(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
}
