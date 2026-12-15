import { afterEach, describe, expect, it, vi } from "vitest";
import { GatewayError, connect, connectionState, ensureInstance, sendText } from "@/lib/whatsapp/gateway";
import type { GatewayConfig } from "@/lib/whatsapp/evolution";

type Call = { method: string; url: string; headers: Record<string, string>; body: unknown };

/** A tiny stand-in for an OpenWA server: answers by "METHOD path". */
function mockOpenWA(routes: Record<string, (body: unknown) => [number, unknown]>) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const key = `${init.method} ${u.pathname}${u.search}`;
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method: String(init.method), url, headers: init.headers as Record<string, string>, body });
    const route = routes[key];
    const [status, json] = route ? route(body) : [404, { statusCode: 404, message: "Not Found" }];
    return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
  }));
  return calls;
}

let n = 0;
const cfg = (): GatewayConfig => ({ url: `https://wa${++n}.example.test`, apiKey: "owa_key_123456", instance: "mocha-cafe", provider: "openwa" });

afterEach(() => vi.unstubAllGlobals());

describe("OpenWA gateway", () => {
  it("creates the session once, with the API key header, under /api", async () => {
    const c = cfg();
    const calls = mockOpenWA({
      "GET /api/sessions?name=mocha-cafe": () => [200, []],
      "POST /api/sessions": () => [201, { id: "s-1", name: "mocha-cafe", status: "created" }],
    });
    await ensureInstance(c);
    expect(calls.map((x) => `${x.method} ${new URL(x.url).pathname}`)).toEqual(["GET /api/sessions", "POST /api/sessions"]);
    expect(calls[1].body).toEqual({ name: "mocha-cafe" });
    expect(calls[0].headers["x-api-key"]).toBe("owa_key_123456");
  });

  it("starts the session and returns the QR code", async () => {
    const c = cfg();
    mockOpenWA({
      "GET /api/sessions?name=mocha-cafe": () => [200, [{ id: "s-2", name: "mocha-cafe", status: "created" }]],
      "GET /api/sessions/s-2": () => [200, { id: "s-2", status: "created" }],
      "POST /api/sessions/s-2/start": () => [200, { id: "s-2", status: "initializing" }],
      "GET /api/sessions/s-2/qr": () => [200, { qrCode: "data:image/png;base64,AAAA", status: "qr_ready" }],
    });
    expect(await connect(c)).toEqual({ state: "qr", qrDataUrl: "data:image/png;base64,AAAA", pairingCode: null });
  });

  it("maps session status to connection state", async () => {
    const c = cfg();
    let status = "ready";
    mockOpenWA({
      "GET /api/sessions?name=mocha-cafe": () => [200, [{ id: "s-3", name: "mocha-cafe" }]],
      "GET /api/sessions/s-3": () => [200, { id: "s-3", status }],
    });
    expect(await connectionState(c)).toBe("open");
    status = "qr_ready";
    expect(await connectionState(c)).toBe("connecting");
    status = "disconnected";
    expect(await connectionState(c)).toBe("close");
  });

  it("sends text to <digits>@c.us and returns the message id", async () => {
    const c = cfg();
    const calls = mockOpenWA({
      "GET /api/sessions?name=mocha-cafe": () => [200, [{ id: "s-4", name: "mocha-cafe" }]],
      "POST /api/sessions/s-4/messages/send-text": () => [201, { messageId: "true_919876543210@c.us_ABC", timestamp: 1 }],
    });
    expect(await sendText(c, "919876543210", "Your order is ready")).toBe("true_919876543210@c.us_ABC");
    expect(calls.at(-1)?.body).toEqual({ chatId: "919876543210@c.us", text: "Your order is ready", linkPreview: false });
  });

  it("treats an unregistered number as permanent and a session hiccup as retryable", async () => {
    const c = cfg();
    let answer: [number, unknown] = [400, { statusCode: 400, message: "Number 919876543210 is not registered on WhatsApp" }];
    mockOpenWA({
      "GET /api/sessions?name=mocha-cafe": () => [200, [{ id: "s-5", name: "mocha-cafe" }]],
      "POST /api/sessions/s-5/messages/send-text": () => answer,
    });
    const notOnWa = await sendText(c, "919876543210", "hi").catch((e) => e);
    expect(notOnWa).toBeInstanceOf(GatewayError);
    expect(notOnWa.permanent).toBe(true);
    answer = [400, { statusCode: 400, message: "Session not active" }];
    const notReady = await sendText(c, "919876543210", "hi").catch((e) => e);
    expect(notReady.permanent).toBe(false);
    answer = [401, { statusCode: 401, message: "Unauthorized" }];
    expect((await sendText(c, "919876543210", "hi").catch((e) => e)).permanent).toBe(true);
  });

  it("refuses session names OpenWA would reject", async () => {
    mockOpenWA({});
    await expect(ensureInstance({ ...cfg(), instance: "my_cafe" })).rejects.toThrow(/letters, numbers and -/);
  });
});
