"use client";

import { useState, useTransition } from "react";
import { CreditCard, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { OnlinePayResult } from "./actions";

const SDK_URL = "https://sdk.cashfree.com/js/v3/cashfree.js";

type CashfreeCheckout = { checkout: (o: { paymentSessionId: string; redirectTarget: "_self" }) => Promise<{ error?: { message?: string } } | void> };
declare global {
  interface Window { Cashfree?: (o: { mode: "sandbox" | "production" }) => CashfreeCheckout }
}

let sdkPromise: Promise<NonNullable<Window["Cashfree"]>> | null = null;

/** Loads Cashfree's official checkout script once (same thing @cashfreepayments/cashfree-js does). */
function loadSdk(): Promise<NonNullable<Window["Cashfree"]>> {
  if (window.Cashfree) return Promise.resolve(window.Cashfree);
  sdkPromise ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = SDK_URL;
    s.async = true;
    s.onload = () => (window.Cashfree ? resolve(window.Cashfree) : reject(new Error("Cashfree.js not available")));
    s.onerror = () => { sdkPromise = null; reject(new Error("Cashfree.js failed to load")); };
    document.head.appendChild(s);
  });
  return sdkPromise;
}

type Props = {
  amount: string;
  askPhone: boolean;
  retry: boolean;
  start: (phone: string | null) => Promise<OnlinePayResult>;
};

/** "Pay online" through the business's Cashfree account (UPI, cards, netbanking, wallets). */
export function OnlinePay({ amount, askPhone, retry, start }: Props) {
  const [needPhone, setNeedPhone] = useState(askPhone);
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [redirecting, setRedirecting] = useState(false);

  function pay() {
    setError(null);
    startTransition(async () => {
      const res = await start(needPhone ? phone : null);
      if (!res.ok) {
        if (res.needPhone) setNeedPhone(true);
        setError(res.message);
        return;
      }
      try {
        const Cashfree = await loadSdk();
        setRedirecting(true);
        const out = await Cashfree({ mode: res.mode }).checkout({ paymentSessionId: res.sessionId, redirectTarget: "_self" });
        if (out && "error" in out && out.error) {
          setRedirecting(false);
          setError(out.error.message ?? "The payment page could not open. Please try again.");
        }
      } catch {
        setRedirecting(false);
        setError("The payment page could not open. Check your connection and try again.");
      }
    });
  }

  const busy = pending || redirecting;
  return (
    <div className="space-y-3">
      <div>
        <h2 className="font-semibold">Pay {amount} online</h2>
        <p className="text-sm text-ink-500">UPI, cards, netbanking or wallets</p>
        {retry && (
          <p className="mt-2 rounded-lg bg-danger-50 p-3 text-sm text-danger-700">
            Your last payment didn&apos;t go through. No money was taken for it. Please try again.
          </p>
        )}
      </div>
      {needPhone && (
        <div className="space-y-1">
          <label htmlFor="pay-phone" className="block text-sm font-medium">Mobile number</label>
          <input id="pay-phone" type="tel" inputMode="tel" autoComplete="tel" maxLength={16} value={phone}
            onChange={(e) => setPhone(e.target.value)} placeholder="98765 43210"
            className="h-11 w-full rounded-lg border border-ink-200 bg-surface px-3 text-sm" />
          <p className="text-xs text-ink-500">The payment provider needs it for your receipt.</p>
        </div>
      )}
      {error && <p className="text-sm text-danger-700" role="alert">{error}</p>}
      <Button type="button" className="h-12 w-full gap-2 text-base" onClick={pay} disabled={busy || (needPhone && phone.trim().length < 10)}>
        <CreditCard className="size-5" aria-hidden />
        {redirecting ? "Opening payment page…" : pending ? "Please wait…" : `Pay ${amount}`}
      </Button>
      <p className="flex items-center gap-1.5 text-xs text-ink-500">
        <ShieldCheck className="size-4 shrink-0" aria-hidden /> Secure payment by Cashfree. Money goes straight to the restaurant.
      </p>
    </div>
  );
}
