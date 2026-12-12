import "server-only";

/**
 * Transactional email through Resend's HTTP API. Server only. Without
 * RESEND_API_KEY nothing is sent and the caller is told so (never faked).
 */
export type EmailMessage = { to: string; subject: string; html: string; text: string; idempotencyKey?: string };
export type EmailResult = { ok: true; id: string } | { ok: false; skipped?: boolean; retryable?: boolean; error: string };

export function emailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
}

function apiBase(): string {
  // Test-only override (a local stub); production always talks to api.resend.com.
  const allow = process.env.NODE_ENV !== "production" || process.env.RESEND_ALLOW_TEST_API === "true";
  return (allow && process.env.RESEND_API_BASE ? process.env.RESEND_API_BASE : "https://api.resend.com").replace(/\/$/, "");
}

export async function sendEmail(msg: EmailMessage): Promise<EmailResult> {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!key || !from) return { ok: false, skipped: true, error: "email not configured (RESEND_API_KEY / EMAIL_FROM)" };
  try {
    const res = await fetch(`${apiBase()}/emails`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`, "content-type": "application/json",
        ...(msg.idempotencyKey ? { "idempotency-key": msg.idempotencyKey.slice(0, 256) } : {}),
      },
      body: JSON.stringify({ from, to: [msg.to], subject: msg.subject, html: msg.html, text: msg.text }),
      redirect: "error", signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json().catch(() => null)) as { id?: string; message?: string; name?: string } | null;
    if (res.ok && body?.id) return { ok: true, id: body.id };
    const error = `resend ${res.status}: ${body?.message ?? body?.name ?? "error"}`.slice(0, 300);
    return { ok: false, error, retryable: res.status === 429 || res.status >= 500 };
  } catch (err) {
    return { ok: false, error: `resend request failed: ${String(err)}`.slice(0, 300), retryable: true };
  }
}
