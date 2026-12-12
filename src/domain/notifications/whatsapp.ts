/**
 * WhatsApp order-update helpers (pure). Used by both free modes:
 *  - click-to-chat: staff open a wa.me link with the message filled in
 *  - gateway: a self-hosted Evolution API server sends it automatically
 *
 * Only transactional order updates exist here. There is deliberately no
 * marketing event: bulk/promotional messages from a personal-WhatsApp gateway
 * are what gets numbers banned, and they need separate marketing consent.
 */

export const WHATSAPP_EVENTS = ["order_confirmed", "order_ready", "order_cancelled"] as const;
export type WhatsAppEvent = (typeof WHATSAPP_EVENTS)[number];

export const WHATSAPP_MODES = ["off", "click_to_chat", "gateway"] as const;
export type WhatsAppMode = (typeof WHATSAPP_MODES)[number];

export const EVENT_LABEL: Record<WhatsAppEvent, string> = {
  order_confirmed: "Order confirmed",
  order_ready: "Order ready",
  order_cancelled: "Order cancelled",
};

export const DEFAULT_MESSAGES: Record<WhatsAppEvent, string> = {
  order_confirmed: "Hi {name}, your order #{order} at {business} is confirmed. We'll message you when it's ready.{link}",
  order_ready: "Hi {name}, your order #{order} at {business} is ready! 🎉{link}",
  order_cancelled: "Hi {name}, sorry — your order #{order} at {business} was cancelled. Please speak to our staff if you have any questions.",
};

export const PLACEHOLDERS = ["{name}", "{order}", "{business}", "{link}"] as const;
export const MAX_MESSAGE_LENGTH = 600;

export type MessageVars = { name?: string | null; order: number | string; business: string; link?: string | null };

/** Fills placeholders. Unknown `{...}` text is left as written. */
export function renderMessage(template: string, v: MessageVars): string {
  const name = v.name?.trim() || "there";
  const link = v.link ? `\nTrack your order: ${v.link}` : "";
  return template
    .replaceAll("{name}", name)
    .replaceAll("{order}", String(v.order))
    .replaceAll("{business}", v.business)
    .replaceAll("{link}", link)
    .trim()
    .slice(0, 1000);
}

export function messageFor(event: WhatsAppEvent, custom: Record<string, unknown> | null | undefined): string {
  const t = custom?.[event];
  return typeof t === "string" && t.trim() ? t : DEFAULT_MESSAGES[event];
}

/** The order status change that triggers each message. */
export function eventForStatus(to: string): WhatsAppEvent | null {
  switch (to) {
    case "confirmed": return "order_confirmed";
    case "ready": return "order_ready";
    case "cancelled": return "order_cancelled";
    default: return null;
  }
}

/** E.164 (+919876543210) → digits only (919876543210), as wa.me and gateways expect. */
export function waDigits(phone: string): string | null {
  const d = phone.replace(/[^\d]/g, "");
  return /^[1-9]\d{6,14}$/.test(d) ? d : null;
}

/** https://wa.me/<digits>?text=... opens WhatsApp with the message ready to send. */
export function waMeLink(phone: string, text: string): string | null {
  const d = waDigits(phone);
  return d ? `https://wa.me/${d}?text=${encodeURIComponent(text)}` : null;
}

/** +919876543210 → +91•••••43210 for logs and screens. */
export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return "—";
  if (phone.length <= 7) return "•••";
  return `${phone.slice(0, 3)}${"•".repeat(Math.max(3, phone.length - 8))}${phone.slice(-5)}`;
}

/**
 * Gateway URL check (also an SSRF guard: the server calls this URL).
 * Production requires https and a public DNS name; IP literals, localhost and
 * internal-looking names are refused. `allowInsecure` is for local testing only.
 */
export function checkGatewayUrl(raw: string, allowInsecure = false): { ok: true; url: string } | { ok: false; reason: string } {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return { ok: false, reason: "Enter a full URL, like https://wa.yourcafe.com" }; }
  if (u.username || u.password) return { ok: false, reason: "Don't put a username or password in the URL." };
  if (u.search || u.hash) return { ok: false, reason: "Remove the ? or # part of the URL." };
  const base = `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`;
  if (allowInsecure) {
    return u.protocol === "https:" || u.protocol === "http:" ? { ok: true, url: base } : { ok: false, reason: "Use an http(s) URL." };
  }
  if (u.protocol !== "https:") return { ok: false, reason: "The gateway must use https://" };
  const host = u.hostname.toLowerCase();
  const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[") || host.includes(":");
  if (isIp) return { ok: false, reason: "Use a domain name, not an IP address." };
  if (!host.includes(".") || host === "localhost" || /\.(localhost|local|internal|lan|home|corp|intranet)$/.test(host)) {
    return { ok: false, reason: "Use a public domain name for your gateway." };
  }
  if (u.port && !["443", "8443"].includes(u.port)) return { ok: false, reason: "Use the standard https port (443)." };
  return { ok: true, url: base };
}

/** Evolution instance names: letters, digits, _ and -. */
export const INSTANCE_NAME_RE = /^[A-Za-z0-9_-]{3,64}$/;
