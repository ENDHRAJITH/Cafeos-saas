"use client";

import { useActionState } from "react";
import { Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ClaimState } from "./actions";

type Props = {
  uri: string;
  qrSvg: string;
  amount: string;
  payeeName: string;
  vpa: string;
  retry: boolean;
  claim: (prev: ClaimState, fd: FormData) => Promise<ClaimState>;
};

/** Direct UPI: opens the customer's UPI app with the amount filled in, then lets them tell staff they've paid. */
export function UpiPay({ uri, qrSvg, amount, payeeName, vpa, retry, claim }: Props) {
  const [state, action, pending] = useActionState(claim, { ok: false });
  return (
    <div className="space-y-4">
      <div>
        <h2 className="font-semibold">Pay {amount} by UPI</h2>
        <p className="text-sm text-ink-500">To {payeeName} · {vpa}</p>
        {retry && (
          <p className="mt-2 rounded-lg bg-danger-50 p-3 text-sm text-danger-700">
            We couldn&apos;t find your last payment. Please try again, or pay at the counter.
          </p>
        )}
      </div>
      <a href={uri} className="flex h-12 w-full items-center justify-center gap-2 rounded-lg bg-primary font-semibold text-white hover:bg-primary-hover">
        <Smartphone className="size-5" aria-hidden /> Open UPI app
      </a>
      <details className="text-sm">
        <summary className="cursor-pointer text-brand-700">Paying from another phone? Show QR</summary>
        <div className="mx-auto mt-3 w-48 [&_svg]:h-auto [&_svg]:w-full" role="img" aria-label="UPI payment QR code" dangerouslySetInnerHTML={{ __html: qrSvg }} />
      </details>
      <form action={action} className="space-y-2 border-t border-ink-100 pt-4">
        <label htmlFor="reference" className="block text-sm font-medium">After paying, tap below</label>
        <input id="reference" name="reference" inputMode="text" autoComplete="off" maxLength={40}
          placeholder="UPI reference / UTR (optional)" aria-describedby="reference-hint"
          className="h-11 w-full rounded-lg border border-ink-200 px-3 text-sm uppercase" />
        <p id="reference-hint" className="text-xs text-ink-500">The 12-digit number in your UPI app helps our staff find your payment faster.</p>
        {state.error && <p className="text-sm text-danger-700" role="alert">{state.error}</p>}
        {state.message && <p className={state.ok ? "text-sm text-brand-800" : "text-sm text-danger-700"} role="status">{state.message}</p>}
        <Button type="submit" variant="secondary" className="h-11 w-full" disabled={pending}>{pending ? "Sending…" : "I've paid"}</Button>
      </form>
      <p className="text-xs text-ink-500">Your order is marked paid only after our staff see the money arrive.</p>
    </div>
  );
}
