import "server-only";

/**
 * CSRF guard for cookie-authenticated route handlers (server actions already
 * check this themselves): the request must come from a page on the same host.
 * Browsers always send Origin on POST; a missing Origin is refused.
 */
export function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host.split(",")[0].trim();
  } catch {
    return false;
  }
}
