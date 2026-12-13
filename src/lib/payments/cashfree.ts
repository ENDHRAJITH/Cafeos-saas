import "server-only";
import { randomUUID } from "node:crypto";
import {
  CASHFREE_API_VERSION, CASHFREE_BASE, toMajor,
  type CashfreeEnvironment, type CfOrder, type CfPayment, type CfRefund,
} from "@/domain/payments/cashfree";

/**
 * Cashfree Payment Gateway REST client (server only). Each business uses its
 * own App ID + Secret Key; nothing here is shared between businesses.
 */
export type CashfreeCredentials = { appId: string; secret: string; environment: CashfreeEnvironment };

export class CashfreeError extends Error {
  constructor(message: string, readonly status: number, readonly code: string | null = null) {
    super(message);
  }
}

const TIMEOUT_MS = 12_000;

/**
 * CASHFREE_SANDBOX_API_URL points *sandbox* calls at a local stand-in for
 * automated tests. Production calls always go to api.cashfree.com.
 */
function baseUrl(env: CashfreeEnvironment): string {
  if (env === "sandbox") {
    const override = process.env.CASHFREE_SANDBOX_API_URL;
    if (override && /^https?:\/\/[^\s]+$/.test(override)) return override.replace(/\/$/, "");
  }
  return CASHFREE_BASE[env];
}

async function call<T>(creds: CashfreeCredentials, method: "GET" | "POST", path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
  const headers: Record<string, string> = {
    "x-client-id": creds.appId,
    "x-client-secret": creds.secret,
    "x-api-version": CASHFREE_API_VERSION,
    "x-request-id": randomUUID(),
    accept: "application/json",
  };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (idempotencyKey) headers["x-idempotency-key"] = idempotencyKey;

  let res: Response;
  try {
    res = await fetch(`${baseUrl(creds.environment)}${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store", redirect: "error",
    });
  } catch (err) {
    throw new CashfreeError(`Could not reach Cashfree (${(err as Error).name === "TimeoutError" ? "timed out" : "network error"})`, 0);
  }
  const text = await res.text();
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    const e = (json ?? {}) as { message?: string; code?: string; type?: string };
    // Cashfree's message never contains the secret; still keep it short.
    throw new CashfreeError((e.message ?? `Cashfree returned ${res.status}`).slice(0, 200), res.status, e.code ?? e.type ?? null);
  }
  return json as T;
}

const enc = encodeURIComponent;

export type CreateOrderInput = {
  orderId: string;
  amountMinor: number;
  currency: string;
  customer: { id: string; phone: string; name?: string | null };
  returnUrl: string;
  notifyUrl: string;
  expiresAt: Date;
  note: string;
};

export async function createOrder(creds: CashfreeCredentials, input: CreateOrderInput): Promise<CfOrder> {
  const out = await call<CfOrder>(creds, "POST", "/orders", {
    order_id: input.orderId,
    order_amount: toMajor(input.amountMinor),
    order_currency: input.currency,
    customer_details: {
      customer_id: input.customer.id,
      customer_phone: input.customer.phone,
      ...(input.customer.name ? { customer_name: input.customer.name.slice(0, 100) } : {}),
    },
    order_meta: { return_url: input.returnUrl, notify_url: input.notifyUrl },
    order_expiry_time: input.expiresAt.toISOString(),
    order_note: input.note.slice(0, 200),
  }, input.orderId);
  if (!out?.payment_session_id) throw new CashfreeError("Cashfree did not return a checkout session", 502);
  return out;
}

export function getOrder(creds: CashfreeCredentials, orderId: string): Promise<CfOrder> {
  return call<CfOrder>(creds, "GET", `/orders/${enc(orderId)}`);
}

export async function getOrderPayments(creds: CashfreeCredentials, orderId: string): Promise<CfPayment[]> {
  const out = await call<CfPayment[] | null>(creds, "GET", `/orders/${enc(orderId)}/payments`);
  return Array.isArray(out) ? out : [];
}

export function createRefund(creds: CashfreeCredentials, orderId: string, refundId: string, amountMinor: number, note: string): Promise<CfRefund> {
  return call<CfRefund>(creds, "POST", `/orders/${enc(orderId)}/refunds`, {
    refund_amount: toMajor(amountMinor), refund_id: refundId, refund_note: note.slice(0, 100),
  }, refundId);
}

export function getRefund(creds: CashfreeCredentials, orderId: string, refundId: string): Promise<CfRefund> {
  return call<CfRefund>(creds, "GET", `/orders/${enc(orderId)}/refunds/${enc(refundId)}`);
}

/**
 * Checks an App ID + Secret Key without creating anything: looking up an order
 * id that cannot exist answers 404 for valid keys and 401/403 for wrong ones.
 */
export async function testCredentials(creds: CashfreeCredentials): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    await getOrder(creds, `cafeos_check_${randomUUID().replace(/-/g, "").slice(0, 16)}`);
    return { ok: true };
  } catch (err) {
    if (err instanceof CashfreeError) {
      if (err.status === 404) return { ok: true };
      if (err.status === 401 || err.status === 403) {
        return { ok: false, message: `Cashfree rejected these keys for ${creds.environment === "sandbox" ? "Test (sandbox)" : "Live (production)"} mode. Check the App ID, Secret Key and mode.` };
      }
      return { ok: false, message: err.status === 0 ? err.message : `Cashfree answered: ${err.message}` };
    }
    throw err;
  }
}
