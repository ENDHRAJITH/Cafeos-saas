import "server-only";
import { checkGatewayUrl } from "@/domain/notifications/whatsapp";

/**
 * Adapter for a self-hosted Evolution API server (https://github.com/EvolutionAPI/evolution-api,
 * Apache-2.0). Evolution links to a normal WhatsApp account through WhatsApp Web
 * (Baileys). It is free and open source but NOT an official Meta API: WhatsApp
 * may restrict or ban numbers used this way. The settings page says so.
 *
 * Contract (Evolution API v2):
 *   POST   /instance/create                 { instanceName, qrcode, integration: "WHATSAPP-BAILEYS" }
 *   GET    /instance/connect/:instance      → { base64, code, pairingCode } or { instance: { state } }
 *   GET    /instance/connectionState/:inst  → { instance: { state: "open" | "close" | "connecting" } }
 *   DELETE /instance/logout/:instance
 *   POST   /message/sendText/:instance      { number, text } → { key: { id } }
 * Auth: header `apikey` (the server's global key or the instance token).
 */
export type GatewayProvider = "evolution" | "openwa";
export type GatewayConfig = { url: string; apiKey: string; instance: string; provider?: GatewayProvider };
export type ConnectionState = "open" | "close" | "connecting";

export class GatewayError extends Error {
  constructor(message: string, readonly status: number | null, readonly permanent = false) {
    super(message);
  }
}

const TIMEOUT_MS = 10_000;

export function allowInsecureGateway(): boolean {
  return process.env.NODE_ENV !== "production" || process.env.WHATSAPP_GATEWAY_ALLOW_INSECURE === "true";
}

async function call<T>(cfg: GatewayConfig, method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
  const checked = checkGatewayUrl(cfg.url, allowInsecureGateway());
  if (!checked.ok) throw new GatewayError(checked.reason, null, true);
  let res: Response;
  try {
    res = await fetch(`${checked.url}${path}`, {
      method,
      headers: { apikey: cfg.apiKey, "content-type": "application/json", accept: "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "error",           // never follow a redirect to somewhere else
      cache: "no-store",
    });
  } catch (err) {
    const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    throw new GatewayError(timeout ? "The gateway did not answer in time." : "Could not reach the gateway.", null);
  }
  const text = await res.text();
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON error page */ }
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) throw new GatewayError("The gateway refused the API key.", res.status, true);
    if (res.status === 404) throw new GatewayError("The gateway has no such instance.", res.status, true);
    const notOnWhatsApp = res.status === 400 && JSON.stringify(json ?? "").includes('"exists":false');
    if (notOnWhatsApp) throw new GatewayError("This number is not on WhatsApp.", res.status, true);
    throw new GatewayError(`The gateway answered ${res.status}.`, res.status, res.status >= 400 && res.status < 500 && res.status !== 429);
  }
  return json as T;
}

const enc = encodeURIComponent;

/** Creates the instance if it doesn't exist yet. Needs the server's global API key. */
export async function ensureInstance(cfg: GatewayConfig): Promise<void> {
  try {
    await connectionState(cfg);
    return;
  } catch (err) {
    if (!(err instanceof GatewayError) || err.status !== 404) throw err;
  }
  await call(cfg, "POST", "/instance/create", { instanceName: cfg.instance, qrcode: true, integration: "WHATSAPP-BAILEYS", rejectCall: false });
}

export type ConnectResult = { state: "open" } | { state: "qr"; qrDataUrl: string | null; pairingCode: string | null };

export async function connect(cfg: GatewayConfig): Promise<ConnectResult> {
  type R = { instance?: { state?: string }; base64?: string; pairingCode?: string | null; error?: boolean; message?: string };
  const r = await call<R>(cfg, "GET", `/instance/connect/${enc(cfg.instance)}`);
  if (r?.error) throw new GatewayError(r.message ? String(r.message).slice(0, 200) : "The gateway could not start a session.", null);
  if (r?.instance?.state === "open") return { state: "open" };
  const qr = typeof r?.base64 === "string" && r.base64.startsWith("data:image/") ? r.base64 : null;
  return { state: "qr", qrDataUrl: qr, pairingCode: r?.pairingCode ?? null };
}

export async function connectionState(cfg: GatewayConfig): Promise<ConnectionState> {
  const r = await call<{ instance?: { state?: string } }>(cfg, "GET", `/instance/connectionState/${enc(cfg.instance)}`);
  const s = r?.instance?.state;
  return s === "open" || s === "connecting" ? s : "close";
}

export async function logout(cfg: GatewayConfig): Promise<void> {
  try {
    await call(cfg, "DELETE", `/instance/logout/${enc(cfg.instance)}`);
  } catch (err) {
    if (err instanceof GatewayError && err.status === 400) return; // already logged out
    throw err;
  }
}

/** Sends a text message. `number` is digits with country code (919876543210). Returns the message id. */
export async function sendText(cfg: GatewayConfig, number: string, text: string): Promise<string | null> {
  const r = await call<{ key?: { id?: string } }>(cfg, "POST", `/message/sendText/${enc(cfg.instance)}`, { number, text, linkPreview: false });
  return r?.key?.id ?? null;
}
