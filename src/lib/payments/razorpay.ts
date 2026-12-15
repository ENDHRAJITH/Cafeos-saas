import "server-only";
import {
  RAZORPAY_API_BASE, razorpayEnvironment, type RazorpayEnvironment, type RzpOrder, type RzpPayment, type RzpRefund,
} from "@/domain/payments/razorpay";

/**
 * Razorpay REST client (server only). Each business uses its own Key ID +
 * Key Secret; nothing here is shared between businesses.
 */
export type RazorpayCredentials = { keyId: string; secret: string; environment: RazorpayEnvironment; webhookSecret: string | null };

export class RazorpayError extends Error {
  constructor(message: string, readonly status: number, readonly code: string | null = null) {
    super(message);
  }
}

const TIMEOUT_MS = 12_000;

/** RAZORPAY_TEST_API_URL points *test-mode* calls at a local stand-in for automated tests. */
function baseUrl(creds: RazorpayCredentials): string {
  if (creds.environment === "sandbox") {
    const override = process.env.RAZORPAY_TEST_API_URL;
    if (override && /^https?:\/\/[^\s]+$/.test(override)) return override.replace(/\/$/, "");
  }
  return RAZORPAY_API_BASE;
}

async function call<T>(creds: RazorpayCredentials, method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {
    authorization: `Basic ${Buffer.from(`${creds.keyId}:${creds.secret}`).toString("base64")}`,
    accept: "application/json",
  };
  if (body !== undefined) headers["content-type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(`${baseUrl(creds)}${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store", redirect: "error",
    });
  } catch (err) {
    throw new RazorpayError(`Could not reach Razorpay (${(err as Error).name === "TimeoutError" ? "timed out" : "network error"})`, 0);
  }
  const text = await res.text();
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    const e = ((json ?? {}) as { error?: { code?: string; description?: string } }).error ?? {};
    // Razorpay's error text never contains the secret; still keep it short.
    throw new RazorpayError((e.description ?? `Razorpay returned ${res.status}`).slice(0, 200), res.status, e.code ?? null);
  }
  return json as T;
}

const enc = encodeURIComponent;

export function createOrder(creds: RazorpayCredentials, input: {
  receipt: string; amountMinor: number; currency: string; notes: Record<string, string>;
}): Promise<RzpOrder> {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) throw new Error("amount must be a positive integer of paise");
  return call<RzpOrder>(creds, "POST", "/orders", {
    amount: input.amountMinor, currency: input.currency, receipt: input.receipt.slice(0, 40), notes: input.notes,
  });
}

export function getOrder(creds: RazorpayCredentials, razorpayOrderId: string): Promise<RzpOrder> {
  return call<RzpOrder>(creds, "GET", `/orders/${enc(razorpayOrderId)}`);
}

export async function getOrderPayments(creds: RazorpayCredentials, razorpayOrderId: string): Promise<RzpPayment[]> {
  const out = await call<{ items?: RzpPayment[] } | null>(creds, "GET", `/orders/${enc(razorpayOrderId)}/payments`);
  return Array.isArray(out?.items) ? out.items : [];
}

export function capturePayment(creds: RazorpayCredentials, paymentId: string, amountMinor: number, currency: string): Promise<RzpPayment> {
  return call<RzpPayment>(creds, "POST", `/payments/${enc(paymentId)}/capture`, { amount: amountMinor, currency });
}

/** Our refund id goes in `receipt`, so a refund can be found again (and never sent twice). */
export function createRefund(creds: RazorpayCredentials, paymentId: string, refundId: string, amountMinor: number, note: string): Promise<RzpRefund> {
  return call<RzpRefund>(creds, "POST", `/payments/${enc(paymentId)}/refund`, {
    amount: amountMinor, speed: "normal", receipt: refundId, notes: { reason: note.slice(0, 250) },
  });
}

export async function findRefund(creds: RazorpayCredentials, paymentId: string, refundId: string): Promise<RzpRefund | null> {
  const out = await call<{ items?: RzpRefund[] } | null>(creds, "GET", `/payments/${enc(paymentId)}/refunds?count=100`);
  return (out?.items ?? []).find((r) => r.receipt === refundId) ?? null;
}

/** Checks a Key ID + Key Secret without creating anything: listing orders needs valid keys. */
export async function testCredentials(keyId: string, secret: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const creds: RazorpayCredentials = { keyId, secret, environment: razorpayEnvironment(keyId), webhookSecret: null };
  try {
    await call(creds, "GET", "/orders?count=1");
    return { ok: true };
  } catch (err) {
    if (err instanceof RazorpayError) {
      if (err.status === 401 || err.status === 403) {
        return { ok: false, message: "Razorpay rejected these keys. Check the Key ID and Key Secret (Dashboard > Account & Settings > API Keys)." };
      }
      return { ok: false, message: err.status === 0 ? err.message : `Razorpay answered: ${err.message}` };
    }
    throw err;
  }
}
