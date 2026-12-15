import { Suspense } from "react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { ActionButton } from "@/components/action-button";
import { CheckboxGroupField, FormShell, SelectField, TextareaField, TextField } from "@/components/form-kit";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { requireFeature, requireStaff } from "@/lib/auth/tenant";
import { dataPlaneAdmin } from "@/lib/tenancy/resolve";
import { formatDateTime } from "@/lib/utils";
import { canStoreSecrets, GATEWAY_KEY_NAME, loadWhatsAppSettings, secretHint } from "@/lib/whatsapp/config";
import { DEFAULT_MESSAGES, EVENT_LABEL, maskPhone, PLACEHOLDERS, WHATSAPP_EVENTS } from "@/domain/notifications/whatsapp";
import { forgetGatewayKey, saveWhatsAppSettings, sendTestMessage } from "./actions";
import { ConnectPanel } from "./connect-panel";

export default function WhatsAppSettingsPage({ params }: PageProps<"/t/[tenant]/settings/whatsapp">) {
  return (
    <div className="max-w-4xl space-y-6">
      <PageHeader title="WhatsApp" description="Tell customers on WhatsApp when their order is confirmed, ready or cancelled. Free — no paid WhatsApp plan needed." />
      <Suspense fallback={<PageSkeleton />}><WhatsApp params={params} /></Suspense>
    </div>
  );
}

type LogRow = { id: string; event_key: string; recipient: string | null; status: string; skip_reason: string | null; last_error: string | null; created_at: string; orders: { order_number: number } | null };

const SKIP_LABEL: Record<string, string> = { no_consent: "Customer didn't agree", no_phone: "No phone number", event_disabled: "Message turned off" };

async function WhatsApp({ params }: { params: PageProps<"/t/[tenant]/settings/whatsapp">["params"] }) {
  const { tenant: slug } = await params;
  const ctx = await requireStaff(slug, "integrations.manage");
  requireFeature(ctx, slug, "whatsapp");
  if (!ctx.tenant.dataPlane) return <Alert tone="danger">WhatsApp settings are unavailable right now.</Alert>;
  const admin = await dataPlaneAdmin(ctx.tenant.dataPlane);
  const [s, hint, logs] = await Promise.all([
    loadWhatsAppSettings(ctx.db, ctx.tenant.id),
    secretHint(admin, ctx.tenant.id, GATEWAY_KEY_NAME),
    ctx.can("notifications.view")
      ? ctx.db.from("notification_logs").select("id, event_key, recipient, status, skip_reason, last_error, created_at, orders ( order_number )")
          .eq("tenant_id", ctx.tenant.id).eq("channel", "whatsapp").order("created_at", { ascending: false }).limit(20).returns<LogRow[]>()
      : Promise.resolve({ data: null }),
  ]);
  const enabledEvents = WHATSAPP_EVENTS.filter((e) => s.events[e] !== false);
  const secretsOk = canStoreSecrets();

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader><CardTitle>How messages are sent</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <ul className="space-y-2 text-sm text-ink-700">
            <li><b>Click-to-send (recommended to start):</b> a WhatsApp button appears on each order. Staff tap it, WhatsApp opens with the message filled in, and they press send from the cafe phone. Free, no setup, no risk to your number.</li>
            <li><b>Automatic (self-hosted gateway):</b> messages go out by themselves through your own{" "}
              <a className="text-brand-700 underline" href="https://github.com/rmyndharis/OpenWA" target="_blank" rel="noreferrer">OpenWA</a> (recommended) or{" "}
              <a className="text-brand-700 underline" href="https://github.com/EvolutionAPI/evolution-api" target="_blank" rel="noreferrer">Evolution API</a>{" "}
              server (free, open source), linked to your WhatsApp by a QR code.</li>
          </ul>
          <Alert tone="warning" title="Read this before using the automatic gateway">
            The gateway works like WhatsApp Web; it is <b>not</b> WhatsApp&apos;s official Business API. WhatsApp&apos;s terms don&apos;t allow
            automated or unofficial clients, and they can restrict or ban the number — use a separate number, not your personal one.
            CafeOS only sends order updates to customers who agreed, never marketing. For a supported option later, move to the official WhatsApp Cloud API.
          </Alert>
          <details className="text-sm text-ink-700">
            <summary className="cursor-pointer font-medium text-brand-700">How do I set up OpenWA?</summary>
            <ol className="mt-2 list-decimal space-y-1 pl-5">
              <li>On a small server with Docker: <code className="rounded bg-ink-50 px-1">git clone https://github.com/rmyndharis/OpenWA.git</code>, then{" "}
                <code className="rounded bg-ink-50 px-1">docker compose up -d</code> inside the folder.</li>
              <li>Put it behind https (for example Caddy or Nginx) so it has an address like <code className="rounded bg-ink-50 px-1">https://wa.yourcafe.com</code>.</li>
              <li>Copy the API key it created: <code className="rounded bg-ink-50 px-1">docker exec openwa-api cat /app/data/.api-key</code>.</li>
              <li>Here choose <b>Automatic</b> and <b>OpenWA</b>, paste the address and the key, Save, then press <b>Connect</b> and scan the QR code with the cafe&apos;s WhatsApp.</li>
            </ol>
          </details>
          <FormShell action={saveWhatsAppSettings.bind(null, slug)} submitLabel="Save" className="grid gap-4 sm:grid-cols-2">
            <SelectField name="mode" label="Sending" defaultValue={s.mode} className="sm:col-span-2" options={[
              { value: "off", label: "Off" },
              { value: "click_to_chat", label: "Click-to-send (staff tap a button)" },
              { value: "gateway", label: "Automatic (self-hosted gateway)" },
            ]} />
            <SelectField name="gatewayProvider" label="Gateway" defaultValue={s.gateway_provider} options={[
              { value: "openwa", label: "OpenWA" },
              { value: "evolution", label: "Evolution API" },
            ]} hint="Only for automatic sending." />
            <TextField name="gatewayUrl" label="Gateway URL" defaultValue={s.gateway_url} placeholder="https://wa.yourcafe.com" autoComplete="off"
              hint="Where your gateway runs. Must be https." />
            <TextField name="instanceName" label="Session name" defaultValue={s.instance_name ?? slug.replace(/[^A-Za-z0-9-]/g, "").slice(0, 50)} maxLength={64}
              hint="Any name, e.g. your cafe name (letters, numbers, -). Created on the gateway when you connect." />
            <TextField name="apiKey" label="Gateway API key" type="password" autoComplete="new-password" maxLength={200}
              placeholder={hint ? `Saved ••••${hint}` : "OpenWA: X-API-Key · Evolution: AUTHENTICATION_API_KEY"}
              hint={!secretsOk ? "This deployment can't store keys yet: SECRETS_ENCRYPTION_KEY is not set." : hint ? "Leave blank to keep the saved key." : "Stored encrypted. Never shown again."} />
            <CheckboxGroupField name="events" label="Send these updates" className="sm:col-span-2" defaultValues={enabledEvents}
              options={WHATSAPP_EVENTS.map((e) => ({ value: e, label: EVENT_LABEL[e] }))} />
            {WHATSAPP_EVENTS.map((e) => (
              <TextareaField key={e} name={`msg_${e}`} label={`${EVENT_LABEL[e]} message`} rows={2} className="sm:col-span-2"
                defaultValue={s.messages[e] ?? DEFAULT_MESSAGES[e]} />
            ))}
            <p className="text-xs text-ink-500 sm:col-span-2">You can use {PLACEHOLDERS.join(" ")} — {"{link}"} adds the order tracking link for QR orders.</p>
          </FormShell>
          {hint && <ActionButton variant="ghost" size="sm" action={forgetGatewayKey.bind(null, slug)} confirm="Remove the saved gateway API key?">Remove saved API key</ActionButton>}
        </CardContent>
      </Card>

      {s.mode === "gateway" && (
        <Card>
          <CardHeader><CardTitle>Connect WhatsApp</CardTitle></CardHeader>
          <CardContent className="space-y-6">
            <ConnectPanel slug={slug} initialState={s.connection_state} lastError={s.last_error} />
            <div>
              <h3 className="mb-2 text-sm font-medium text-ink-800">Send a test message</h3>
              <FormShell action={sendTestMessage.bind(null, slug)} submitLabel="Send test" inline>
                <TextField name="phone" label="Mobile number" inputMode="tel" maxLength={20} placeholder="98765 43210" />
              </FormShell>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader><CardTitle>Customer consent</CardTitle></CardHeader>
        <CardContent className="text-sm text-ink-700">
          Messages go only to customers who agreed: QR customers tick &ldquo;Send me order updates on WhatsApp&rdquo; at checkout, and cashiers
          tick &ldquo;Customer agreed to WhatsApp updates&rdquo; on the POS after asking. Each agreement is recorded with when and how it was given.
        </CardContent>
      </Card>

      {logs.data && (
        <Card>
          <CardHeader><CardTitle>Recent automatic messages</CardTitle></CardHeader>
          <CardContent>
            {logs.data.length === 0 ? <p className="text-sm text-ink-500">Nothing sent yet.</p> : (
              <Table>
                <THead><TR><TH>Time</TH><TH>Order</TH><TH>Update</TH><TH>To</TH><TH>Result</TH></TR></THead>
                <TBody>
                  {logs.data.map((l) => (
                    <TR key={l.id}>
                      <TD className="whitespace-nowrap">{formatDateTime(l.created_at)}</TD>
                      <TD>{l.orders ? `#${l.orders.order_number}` : "—"}</TD>
                      <TD>{EVENT_LABEL[l.event_key as keyof typeof EVENT_LABEL] ?? l.event_key}</TD>
                      <TD className="font-mono text-xs">{maskPhone(l.recipient)}</TD>
                      <TD>
                        <Badge tone={l.status === "sent" ? "success" : l.status === "failed" ? "danger" : l.status === "skipped" ? "neutral" : "warning"}>{l.status}</Badge>
                        {(l.skip_reason || l.last_error) && <span className="ml-2 text-xs text-ink-500">{l.skip_reason ? SKIP_LABEL[l.skip_reason] ?? l.skip_reason : l.last_error}</span>}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
