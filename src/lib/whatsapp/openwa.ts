import "server-only";
import { checkGatewayUrl } from "@/domain/notifications/whatsapp";
import { GatewayError, allowInsecureGateway, type ConnectResult, type ConnectionState, type GatewayConfig } from "./evolution";

/**
 * Adapter for a self-hosted OpenWA server (https://github.com/rmyndharis/OpenWA,
 * MIT). Like Evolution, OpenWA links to a normal WhatsApp account through
 * WhatsApp Web; it is NOT an official Meta API and WhatsApp may restrict or
 * ban numbers used this way. The settings page says so.
 *
 * Contract (OpenWA REST API, base <url>/api, header X-API-Key):
 *   GET    /sessions?name=<name>             → [{ id, name, status }]
 *   POST   /sessions                         { name } → { id, status }
 *   GET    /sessions/:id                     → { status: created | initializing | qr_ready | authenticating
 *                                                  | ready | disconnected | action_required | failed }
 *   POST   /sessions/:id/start
 *   GET    /sessions/:id/qr                  → { qrCode: "data:image/png;base64,…", status }
 *   POST   /sessions/:id/logout
 *   POST   /sessions/:id/messages/send-text  { chatId: "<digits>@c.us", text } → { messageId }
 * Our "instance name" is the OpenWA session name (letters, digits and -).
 */

const TIMEOUT_MS = 10_000;
export const OPENWA_SESSION_NAME_RE = /^[A-Za-z0-9-]{3,50}$/;

type Session = { id?: string; name?: string; status?: string; lastError?: string | null };

function apiBase(url: string): string {
  const checked = checkGatewayUrl(url, allowInsecureGateway());
  if (!checked.ok) throw new GatewayError(checked.reason, null, true);
  // Accept both https://wa.example.com and https://wa.example.com/api.
  return `${checked.url.replace(/\/api$/, "")}/api`;
}

async function call<T>(cfg: GatewayConfig, method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${apiBase(cfg.url)}${path}`, {
      method,
      headers: { "x-api-key": cfg.apiKey, "content-type": "application/json", accept: "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "error",
      cache: "no-store",
    });
  } catch (err) {
    if (err instanceof GatewayError) throw err;
    const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    throw new GatewayError(timeout ? "The gateway did not answer in time." : "Could not reach the gateway.", null);
  }
  const text = await res.text();
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON error page */ }
  if (!res.ok) {
    const raw = (json as { message?: unknown } | null)?.message;
    const msg = (Array.isArray(raw) ? raw.join(", ") : typeof raw === "string" ? raw : "").slice(0, 200);
    if (res.status === 401 || res.status === 403) throw new GatewayError("The gateway refused the API key.", res.status, true);
    if (res.status === 404) throw new GatewayError("The gateway has no such session.", res.status, true);
    if (res.status === 400 && /unregistered|not registered|not on whatsapp|not exist/i.test(msg)) {
      throw new GatewayError("This number is not on WhatsApp.", res.status, true);
    }
    // 400 here is usually "session not active": worth retrying once it reconnects.
    if (res.status === 400) throw new GatewayError(msg ? `The gateway said: ${msg}` : "The WhatsApp session is not ready.", res.status);
    throw new GatewayError(`The gateway answered ${res.status}.`, res.status, res.status >= 400 && res.status < 500 && res.status !== 429 && res.status !== 409);
  }
  return json as T;
}

const enc = encodeURIComponent;

/** Session ids by gateway + name, so sending a message needs one request, not two. */
const ids = new Map<string, string>();
const cacheKey = (cfg: GatewayConfig) => `${cfg.url}|${cfg.instance}`;

async function findSession(cfg: GatewayConfig): Promise<Session | null> {
  const list = await call<Session[]>(cfg, "GET", `/sessions?name=${enc(cfg.instance)}`);
  const s = Array.isArray(list) ? list.find((x) => x.name === cfg.instance && x.id) : undefined;
  if (s?.id) ids.set(cacheKey(cfg), s.id);
  return s ?? null;
}

async function sessionId(cfg: GatewayConfig): Promise<string> {
  const known = ids.get(cacheKey(cfg));
  if (known) return known;
  const s = await findSession(cfg);
  if (!s?.id) throw new GatewayError("The gateway has no such session. Press Connect in Settings → WhatsApp.", 404, true);
  return s.id;
}

/** A call by session id; a stale cached id (session deleted and made again) is looked up once more. */
async function onSession<T>(cfg: GatewayConfig, method: "GET" | "POST", sub: string, body?: unknown): Promise<T> {
  const id = await sessionId(cfg);
  try {
    return await call<T>(cfg, method, `/sessions/${enc(id)}${sub}`, body);
  } catch (err) {
    if (!(err instanceof GatewayError) || err.status !== 404 || !ids.has(cacheKey(cfg))) throw err;
    ids.delete(cacheKey(cfg));
    return call<T>(cfg, method, `/sessions/${enc(await sessionId(cfg))}${sub}`, body);
  }
}

function toState(status: string | undefined): ConnectionState {
  if (status === "ready") return "open";
  if (status === "created" || status === "initializing" || status === "qr_ready" || status === "authenticating") return "connecting";
  return "close";
}

/** Creates the session if it doesn't exist yet. Needs an admin or operator API key. */
export async function ensureInstance(cfg: GatewayConfig): Promise<void> {
  if (!OPENWA_SESSION_NAME_RE.test(cfg.instance)) {
    throw new GatewayError("For OpenWA the session name can use only letters, numbers and - (3 to 50).", null, true);
  }
  if (await findSession(cfg)) return;
  const s = await call<Session>(cfg, "POST", "/sessions", { name: cfg.instance });
  if (s?.id) ids.set(cacheKey(cfg), s.id);
}

export async function connect(cfg: GatewayConfig): Promise<ConnectResult> {
  let s = await onSession<Session>(cfg, "GET", "");
  if (s?.status === "ready") return { state: "open" };
  if (!s?.status || ["created", "disconnected", "failed"].includes(s.status)) {
    try {
      s = await onSession<Session>(cfg, "POST", "/start");
    } catch (err) {
      // "already started / starting" is fine: the QR is on its way.
      if (!(err instanceof GatewayError) || err.status !== 400) throw err;
    }
    if (s?.status === "ready") return { state: "open" };
  }
  if (s?.status === "action_required") {
    throw new GatewayError(s.lastError ? `WhatsApp needs attention: ${String(s.lastError).slice(0, 150)}` : "WhatsApp needs attention on the gateway dashboard.", null);
  }
  try {
    const qr = await onSession<{ qrCode?: string; status?: string }>(cfg, "GET", "/qr");
    if (qr?.status === "ready") return { state: "open" };
    const data = typeof qr?.qrCode === "string" && qr.qrCode.startsWith("data:image/") ? qr.qrCode : null;
    return { state: "qr", qrDataUrl: data, pairingCode: null };
  } catch (err) {
    // 400: QR not ready yet (or already linked); the page asks to press Connect again.
    if (err instanceof GatewayError && err.status === 400) return { state: "qr", qrDataUrl: null, pairingCode: null };
    throw err;
  }
}

export async function connectionState(cfg: GatewayConfig): Promise<ConnectionState> {
  const s = await onSession<Session>(cfg, "GET", "");
  return toState(s?.status);
}

export async function logout(cfg: GatewayConfig): Promise<void> {
  try {
    await onSession(cfg, "POST", "/logout");
  } catch (err) {
    if (err instanceof GatewayError && (err.status === 400 || err.status === 404)) return; // already logged out / gone
    throw err;
  }
}

/** Sends a text message. `number` is digits with country code (919876543210). Returns the message id. */
export async function sendText(cfg: GatewayConfig, number: string, text: string): Promise<string | null> {
  if (!/^\d{7,15}$/.test(number)) throw new GatewayError("That phone number is not valid.", null, true);
  const r = await onSession<{ messageId?: string }>(cfg, "POST", "/messages/send-text", { chatId: `${number}@c.us`, text, linkPreview: false });
  return r?.messageId ?? null;
}
