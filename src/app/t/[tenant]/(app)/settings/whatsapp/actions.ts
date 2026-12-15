"use server";

import { unstable_rethrow } from "next/navigation";
import { revalidatePath } from "next/cache";
import { ActionError, check, tenantAction } from "@/lib/tenant-action";
import { assertStaff, type StaffContext } from "@/lib/auth/tenant";
import { AuthorizationError } from "@/lib/auth/platform";
import { dataPlaneAdmin } from "@/lib/tenancy/resolve";
import { rateLimit } from "@/lib/rate-limit";
import { fieldErrors, formToObject, type FormState } from "@/lib/validation/tenant";
import { testMessageSchema, whatsappSettingsSchema } from "@/lib/validation/management";
import { checkGatewayUrl, DEFAULT_MESSAGES, renderMessage, waDigits, WHATSAPP_EVENTS } from "@/domain/notifications/whatsapp";
import {
  canStoreSecrets, deleteIntegrationSecret, GATEWAY_KEY_NAME, gatewayConfig, loadWhatsAppSettings, putIntegrationSecret, secretHint,
} from "@/lib/whatsapp/config";
import * as evo from "@/lib/whatsapp/gateway";
import { OPENWA_SESSION_NAME_RE } from "@/lib/whatsapp/openwa";

/** Saves mode, gateway details and message texts. The API key is encrypted before it is stored. */
export async function saveWhatsAppSettings(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd, { arrays: ["events"] });
  const parsed = whatsappSettingsSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  let gatewayUrl: string | null = null;
  if (v.gatewayUrl !== "") {
    const checked = checkGatewayUrl(v.gatewayUrl, evo.allowInsecureGateway());
    if (!checked.ok) return { ok: false, errors: { gatewayUrl: [checked.reason] }, values: raw };
    gatewayUrl = checked.url;
  }
  if (v.gatewayProvider === "openwa" && v.instanceName !== "" && !OPENWA_SESSION_NAME_RE.test(v.instanceName)) {
    return { ok: false, errors: { instanceName: ["For OpenWA use only letters, numbers and - (3 to 50)"] }, values: raw };
  }
  return tenantAction(slug, "integrations.manage", async (ctx) => {
    if (!ctx.hasFeature("whatsapp")) throw new ActionError("WhatsApp is not included in your plan.");
    if (!ctx.tenant.dataPlane) throw new ActionError("WhatsApp settings are unavailable right now.");
    const admin = await dataPlaneAdmin(ctx.tenant.dataPlane);
    if (v.apiKey !== "") {
      if (!canStoreSecrets()) throw new ActionError("This deployment can't store API keys yet (SECRETS_ENCRYPTION_KEY is not set). Ask your administrator.");
      await putIntegrationSecret(admin, ctx.tenant.id, GATEWAY_KEY_NAME, v.apiKey);
    }
    if (v.mode === "gateway" && !(await secretHint(admin, ctx.tenant.id, GATEWAY_KEY_NAME))) {
      throw new ActionError("Enter the gateway API key.", { apiKey: ["Enter the gateway API key"] });
    }
    const messages = Object.fromEntries(WHATSAPP_EVENTS.flatMap((e) => {
      const t = v[`msg_${e}`];
      return t && t !== DEFAULT_MESSAGES[e] ? [[e, t]] : [];
    }));
    const events = Object.fromEntries(WHATSAPP_EVENTS.map((e) => [e, v.events.includes(e)]));
    // RLS (integrations.manage) authorizes the write again in the database.
    check(await ctx.db.from("whatsapp_settings").upsert({
      tenant_id: ctx.tenant.id, mode: v.mode, gateway_provider: v.gatewayProvider, gateway_url: gatewayUrl, instance_name: v.instanceName || null, events, messages,
    }, { onConflict: "tenant_id" }).select("tenant_id").single());
    return v.mode === "off" ? "WhatsApp updates are off." : v.mode === "click_to_chat" ? "Saved. Staff will see a WhatsApp button on orders." : "Saved. Now connect your WhatsApp below.";
  });
}

export type ConnectState =
  | { ok: true; state: "open" | "close" | "connecting"; qr?: string | null; pairingCode?: string | null; message?: string }
  | { ok: false; message: string };

/** Authorizes, then loads the gateway config with the decrypted key (server only). */
async function withGateway(slug: string, fn: (ctx: StaffContext, cfg: evo.GatewayConfig, admin: Awaited<ReturnType<typeof dataPlaneAdmin>>) => Promise<ConnectState>): Promise<ConnectState> {
  try {
    const ctx = await assertStaff(slug, "integrations.manage");
    if (!ctx.hasFeature("whatsapp")) return { ok: false, message: "WhatsApp is not included in your plan." };
    if (!ctx.tenant.dataPlane) return { ok: false, message: "WhatsApp settings are unavailable right now." };
    const admin = await dataPlaneAdmin(ctx.tenant.dataPlane);
    const s = await loadWhatsAppSettings(ctx.db, ctx.tenant.id);
    if (s.mode !== "gateway") return { ok: false, message: "Choose “Automatic (self-hosted gateway)” and save first." };
    const cfg = await gatewayConfig(admin, ctx.tenant.id, s);
    if (!cfg) return { ok: false, message: "Save the gateway URL, instance name and API key first." };
    if (!(await rateLimit(`wa-gw:${ctx.tenant.id}`, 30, 60))) return { ok: false, message: "Too many tries. Wait a minute." };
    try {
      const out = await fn(ctx, cfg, admin);
      revalidatePath(`/t/${slug}/settings/whatsapp`);
      return out;
    } catch (err) {
      if (err instanceof evo.GatewayError) {
        await admin.rpc("set_whatsapp_connection", { p_tenant: ctx.tenant.id, p_state: "error", p_error: err.message });
        return { ok: false, message: err.message };
      }
      throw err;
    }
  } catch (err) {
    unstable_rethrow(err);
    if (err instanceof AuthorizationError) return { ok: false, message: "You don't have permission to do that." };
    console.error(JSON.stringify({ level: "error", msg: "whatsapp gateway action failed", error: String(err) }));
    return { ok: false, message: "Something went wrong. Please try again." };
  }
}

/** Creates the instance if needed and returns a QR code to scan (or "open" when already linked). */
export async function connectWhatsApp(slug: string): Promise<ConnectState> {
  return withGateway(slug, async (ctx, cfg, admin) => {
    await evo.ensureInstance(cfg);
    const r = await evo.connect(cfg);
    const state = r.state === "open" ? "open" : "connecting";
    await admin.rpc("set_whatsapp_connection", { p_tenant: ctx.tenant.id, p_state: state, p_error: null });
    if (r.state === "open") return { ok: true, state: "open", message: "WhatsApp is connected." };
    if (!r.qrDataUrl && !r.pairingCode) return { ok: true, state: "connecting", message: "The gateway is starting. Press Connect again in a few seconds." };
    return { ok: true, state: "connecting", qr: r.qrDataUrl, pairingCode: r.pairingCode };
  });
}

export async function checkWhatsApp(slug: string): Promise<ConnectState> {
  return withGateway(slug, async (ctx, cfg, admin) => {
    const state = await evo.connectionState(cfg);
    await admin.rpc("set_whatsapp_connection", { p_tenant: ctx.tenant.id, p_state: state, p_error: null });
    return { ok: true, state, message: state === "open" ? "WhatsApp is connected." : state === "connecting" ? "Waiting for the QR scan…" : "Not connected." };
  });
}

export async function disconnectWhatsApp(slug: string): Promise<ConnectState> {
  return withGateway(slug, async (ctx, cfg, admin) => {
    await evo.logout(cfg);
    await admin.rpc("set_whatsapp_connection", { p_tenant: ctx.tenant.id, p_state: "close", p_error: null });
    return { ok: true, state: "close", message: "WhatsApp disconnected." };
  });
}

export async function sendTestMessage(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const parsed = testMessageSchema.safeParse({ phone: String(fd.get("phone") ?? "") });
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error) };
  const r = await withGateway(slug, async (ctx, cfg) => {
    if (!(await rateLimit(`wa-test:${ctx.tenant.id}`, 5, 600))) return { ok: false, message: "Only 5 test messages every 10 minutes." };
    const text = renderMessage("Test message from {business} via CafeOS. WhatsApp updates are working ✅", { order: 0, business: ctx.tenant.displayName });
    await evo.sendText(cfg, waDigits(parsed.data.phone)!, text);
    return { ok: true, state: "open", message: "Test message sent. Check that phone." };
  });
  return { ok: r.ok, message: r.message };
}

/** Removes the saved API key and turns automatic sending off. */
export async function forgetGatewayKey(slug: string): Promise<FormState> {
  return tenantAction(slug, "integrations.manage", async (ctx) => {
    if (!ctx.hasFeature("whatsapp")) throw new ActionError("WhatsApp is not included in your plan.");
    if (!ctx.tenant.dataPlane) throw new ActionError("WhatsApp settings are unavailable right now.");
    const admin = await dataPlaneAdmin(ctx.tenant.dataPlane);
    const s = await loadWhatsAppSettings(ctx.db, ctx.tenant.id);
    if (s.mode === "gateway") {
      check(await ctx.db.from("whatsapp_settings").update({ mode: "click_to_chat" }).eq("tenant_id", ctx.tenant.id).select("tenant_id").single());
    }
    await deleteIntegrationSecret(admin, ctx.tenant.id, GATEWAY_KEY_NAME);
    await admin.rpc("set_whatsapp_connection", { p_tenant: ctx.tenant.id, p_state: "unknown", p_error: null });
    return "API key removed. Messages switched to click-to-send.";
  });
}
