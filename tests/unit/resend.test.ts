import { afterEach, describe, expect, it, vi } from "vitest";
import { sendEmail } from "@/lib/email/resend";

const msg = { to: "owner@example.test", subject: "Invoice", html: "<p>x</p>", text: "x", idempotencyKey: "inv-1" };

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("sendEmail (Resend adapter)", () => {
  it("skips without configuration and never calls the network", async () => {
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    vi.stubEnv("RESEND_API_KEY", ""); vi.stubEnv("EMAIL_FROM", "");
    const r = await sendEmail(msg);
    expect(r).toMatchObject({ ok: false, skipped: true });
    expect(f).not.toHaveBeenCalled();
  });

  it("posts with bearer auth and an idempotency key", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test"); vi.stubEnv("EMAIL_FROM", "Billing <billing@example.test>");
    const f = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe("https://api.resend.com/emails");
      const h = init.headers as Record<string, string>;
      expect(h.authorization).toBe("Bearer re_test");
      expect(h["idempotency-key"]).toBe("inv-1");
      expect(JSON.parse(String(init.body))).toMatchObject({ to: ["owner@example.test"], subject: "Invoice" });
      return new Response(JSON.stringify({ id: "em_1" }), { status: 200 });
    });
    vi.stubGlobal("fetch", f);
    expect(await sendEmail(msg)).toEqual({ ok: true, id: "em_1" });
  });

  it("marks 429/5xx retryable and 4xx not", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test"); vi.stubEnv("EMAIL_FROM", "b@example.test");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ message: "rate" }), { status: 429 })));
    expect(await sendEmail(msg)).toMatchObject({ ok: false, retryable: true });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ message: "bad from" }), { status: 422 })));
    expect(await sendEmail(msg)).toMatchObject({ ok: false, retryable: false, error: "resend 422: bad from" });
  });

  it("ignores the test API override in production", async () => {
    vi.stubEnv("NODE_ENV", "production"); vi.stubEnv("RESEND_API_BASE", "http://evil.test");
    vi.stubEnv("RESEND_API_KEY", "re_test"); vi.stubEnv("EMAIL_FROM", "b@example.test");
    const f = vi.fn<(url: string) => Promise<Response>>(async () => new Response(JSON.stringify({ id: "x" }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    await sendEmail(msg);
    expect(f.mock.calls[0][0]).toBe("https://api.resend.com/emails");
  });
});
