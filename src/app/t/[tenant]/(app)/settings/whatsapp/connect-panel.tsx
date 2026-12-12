"use client";
import { useEffect, useState, useTransition } from "react";
import { Loader2, QrCode, RefreshCw, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { checkWhatsApp, connectWhatsApp, disconnectWhatsApp, type ConnectState } from "./actions";

const STATE_LABEL = { open: "Connected", connecting: "Waiting for scan", close: "Not connected", unknown: "Not checked", error: "Error" } as const;
type State = keyof typeof STATE_LABEL;

/** Connect a WhatsApp number to the self-hosted gateway by scanning a QR code. */
export function ConnectPanel({ slug, initialState, lastError }: { slug: string; initialState: State; lastError: string | null }) {
  const [state, setState] = useState<State>(initialState);
  const [qr, setQr] = useState<{ img: string | null; code: string | null } | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(lastError && initialState === "error" ? { ok: false, text: lastError } : null);
  const [pending, start] = useTransition();

  function apply(r: ConnectState) {
    if (!r.ok) { setState("error"); setMessage({ ok: false, text: r.message }); return; }
    setState(r.state);
    if (r.state === "open") setQr(null);
    else if (r.qr !== undefined || r.pairingCode !== undefined) setQr({ img: r.qr ?? null, code: r.pairingCode ?? null });
    setMessage(r.message ? { ok: true, text: r.message } : null);
  }
  const run = (fn: (slug: string) => Promise<ConnectState>) => start(async () => apply(await fn(slug)));

  // While a QR is on screen, check every 5 s whether it was scanned (WhatsApp rotates the QR; press Connect for a new one).
  useEffect(() => {
    if (!qr) return;
    const t = setInterval(async () => {
      const r = await checkWhatsApp(slug);
      if (r.ok && r.state === "open") { setQr(null); setState("open"); setMessage({ ok: true, text: "WhatsApp is connected." }); }
    }, 5000);
    const stop = setTimeout(() => clearInterval(t), 120_000);
    return () => { clearInterval(t); clearTimeout(stop); };
  }, [qr, slug]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-ink-700">Status:</span>
        <Badge tone={state === "open" ? "success" : state === "error" ? "danger" : state === "connecting" ? "warning" : "neutral"}>{STATE_LABEL[state]}</Badge>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => run(connectWhatsApp)} disabled={pending}>
          {pending ? <Loader2 className="animate-spin" aria-hidden /> : <QrCode aria-hidden />} Connect (show QR)
        </Button>
        <Button variant="secondary" onClick={() => run(checkWhatsApp)} disabled={pending}><RefreshCw aria-hidden /> Check status</Button>
        <Button variant="secondary" onClick={() => { if (window.confirm("Disconnect this WhatsApp number from the gateway?")) run(disconnectWhatsApp); }} disabled={pending}>
          <Unplug aria-hidden /> Disconnect
        </Button>
      </div>
      {message && <p role="status" className={message.ok ? "text-sm text-brand-700" : "text-sm text-danger-600"}>{message.text}</p>}
      {qr && (
        <div className="w-fit rounded-lg border border-ink-100 p-3 text-center">
          {qr.img && (
            // eslint-disable-next-line @next/next/no-img-element -- data: URL from the gateway
            <img src={qr.img} alt="WhatsApp link QR code" width={240} height={240} className="mx-auto" />
          )}
          {qr.code && <p className="mt-2 font-mono text-lg tracking-widest">{qr.code}</p>}
          <p className="mt-2 max-w-60 text-xs text-ink-500">
            On the cafe phone: WhatsApp → Settings → Linked devices → Link a device, then scan this code.
          </p>
        </div>
      )}
    </div>
  );
}
