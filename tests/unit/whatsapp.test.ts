import { describe, expect, it } from "vitest";
import {
  checkGatewayUrl, DEFAULT_MESSAGES, eventForStatus, maskPhone, messageFor, renderMessage, waDigits, waMeLink,
} from "@/domain/notifications/whatsapp";
import { whatsappSettingsSchema } from "@/lib/validation/management";

describe("whatsapp messages", () => {
  it("fills placeholders and adds the tracking link only when there is one", () => {
    const t = renderMessage(DEFAULT_MESSAGES.order_ready, { name: "Asha", order: 42, business: "Demo Cafe", link: "https://x.test/o/1?k=abc" });
    expect(t).toContain("Hi Asha, your order #42 at Demo Cafe is ready!");
    expect(t).toContain("Track your order: https://x.test/o/1?k=abc");
    const n = renderMessage(DEFAULT_MESSAGES.order_ready, { name: "", order: 7, business: "B" });
    expect(n).toBe("Hi there, your order #7 at B is ready! 🎉");
  });
  it("uses custom text when set, default otherwise", () => {
    expect(messageFor("order_ready", { order_ready: "Ready {order}" })).toBe("Ready {order}");
    expect(messageFor("order_ready", { order_ready: "  " })).toBe(DEFAULT_MESSAGES.order_ready);
    expect(messageFor("order_ready", null)).toBe(DEFAULT_MESSAGES.order_ready);
  });
  it("maps only order updates, never marketing", () => {
    expect(eventForStatus("confirmed")).toBe("order_confirmed");
    expect(eventForStatus("ready")).toBe("order_ready");
    expect(eventForStatus("cancelled")).toBe("order_cancelled");
    expect(eventForStatus("preparing")).toBeNull();
    expect(eventForStatus("completed")).toBeNull();
  });
});

describe("phones and links", () => {
  it("turns E.164 into wa.me digits", () => {
    expect(waDigits("+919876543210")).toBe("919876543210");
    expect(waDigits("+0123")).toBeNull();
    expect(waMeLink("+919876543210", "Hi & bye")).toBe("https://wa.me/919876543210?text=Hi%20%26%20bye");
  });
  it("masks phones", () => {
    expect(maskPhone("+919876543210")).toBe("+91•••••43210");
    expect(maskPhone(null)).toBe("—");
  });
});

describe("gateway URL guard", () => {
  it("accepts public https URLs and strips trailing slashes", () => {
    expect(checkGatewayUrl("https://wa.mycafe.com/")).toEqual({ ok: true, url: "https://wa.mycafe.com" });
    expect(checkGatewayUrl("https://wa.mycafe.com/evo")).toEqual({ ok: true, url: "https://wa.mycafe.com/evo" });
  });
  it.each([
    "http://wa.mycafe.com", "https://127.0.0.1", "https://[::1]", "https://localhost", "https://169.254.169.254",
    "https://gateway.internal", "https://user:pw@wa.mycafe.com", "https://wa.mycafe.com:5432", "https://wa.mycafe.com/?a=1", "not a url",
  ])("refuses %s", (u) => {
    expect(checkGatewayUrl(u).ok).toBe(false);
  });
  it("allows http and local hosts only when insecure mode is on (local testing)", () => {
    expect(checkGatewayUrl("http://127.0.0.1:8080", true)).toEqual({ ok: true, url: "http://127.0.0.1:8080" });
    expect(checkGatewayUrl("ftp://x.test", true).ok).toBe(false);
  });
});

describe("settings form", () => {
  const base = { mode: "gateway", gatewayUrl: "", instanceName: "", apiKey: "", events: [], msg_order_confirmed: "", msg_order_ready: "", msg_order_cancelled: "" };
  it("gateway mode needs a URL and an instance", () => {
    const r = whatsappSettingsSchema.safeParse(base);
    expect(r.success).toBe(false);
  });
  it("rejects bad instance names and unknown events", () => {
    expect(whatsappSettingsSchema.safeParse({ ...base, mode: "off", instanceName: "a b" }).success).toBe(false);
    expect(whatsappSettingsSchema.safeParse({ ...base, mode: "off", events: ["marketing"] }).success).toBe(false);
  });
  it("accepts a click-to-send setup", () => {
    expect(whatsappSettingsSchema.safeParse({ ...base, mode: "click_to_chat", events: ["order_ready"] }).success).toBe(true);
  });
});
