/**
 * The browser only ever talks to this app (Supabase, Claude, Cloudinary and
 * WhatsApp gateways are called from the server), so connect/form/frame stay
 * on 'self'. script-src keeps 'unsafe-inline' because the App Router streams
 * inline bootstrap scripts and cached pages can't carry a per-request nonce;
 * the rest of the policy (no third-party script origins, no framing, no
 * plugins, no foreign form targets or base URLs) still applies.
 *
 * One exception: the customer order pages (/order/…) load the payment
 * gateway's checkout script (Cashfree or Razorpay), which opens the gateway's
 * own payment page or window. Only those pages allow the gateways' origins;
 * staff and platform pages never do.
 */
const GATEWAY_SCRIPTS = "https://sdk.cashfree.com https://checkout.razorpay.com";
const GATEWAY_ORIGINS = "https://*.cashfree.com https://*.razorpay.com";

export function contentSecurityPolicy(pathname = "/"): string {
  const dev = process.env.NODE_ENV !== "production";
  const https = (process.env.APP_URL ?? "").startsWith("https://");
  const gateway = pathname.startsWith("/order/");
  const extra = (v: string) => (gateway ? ` ${v}` : "");
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}${extra(GATEWAY_SCRIPTS)}`,
    "style-src 'self' 'unsafe-inline'",
    // Menu photos come from Cloudinary or a business's own storage URL.
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src 'self'${dev ? " ws: http://localhost:*" : ""}${extra(GATEWAY_ORIGINS)}`,
    gateway ? `frame-src ${GATEWAY_ORIGINS}` : "frame-src 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    `form-action 'self'${extra(GATEWAY_ORIGINS)}`,
    "manifest-src 'self'",
    "worker-src 'self' blob:",
    ...(https ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}
