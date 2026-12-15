"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/validation/tenant";
import { cancelOrder, refundOnlinePayment, rejectPaymentClaim } from "./actions";

type ReasonFormProps = {
  id: string;
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
  openLabel: string; submitLabel: string; keepLabel: string; label: string; placeholder: string;
};

/** A button that opens a small form asking for a reason, then runs the action. */
function ReasonForm({ id, action: bound, openLabel, submitLabel, keepLabel, label, placeholder }: ReasonFormProps) {
  const [open, setOpen] = useState(false);
  const [state, action] = useActionState<FormState, FormData>(bound, { ok: false });
  if (!open) return <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>{openLabel}</Button>;
  return (
    <form action={action} className="w-full space-y-2 rounded-lg bg-ink-50 p-3">
      <label htmlFor={id} className="block text-xs font-medium">{label}</label>
      <input id={id} name="reason" required maxLength={300} placeholder={placeholder}
        className="h-9 w-full rounded-md border border-ink-100 bg-surface px-2 text-sm" />
      {(state.errors?.reason?.[0] || state.message) && (
        <p role="alert" className={state.ok ? "text-xs text-brand-700" : "text-xs text-danger-600"}>{state.errors?.reason?.[0] ?? state.message}</p>
      )}
      <div className="flex gap-2">
        <SubmitButton size="sm" variant="danger">{submitLabel}</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>{keepLabel}</Button>
      </div>
    </form>
  );
}

/** "Cancel" button that asks for the reason the customer will see. */
export function CancelOrder({ slug, orderId }: { slug: string; orderId: string }) {
  return <ReasonForm id={`reason-${orderId}`} action={cancelOrder.bind(null, slug, orderId)} openLabel="Cancel order"
    submitLabel="Cancel order" keepLabel="Keep order" label="Reason (shown to the customer)" placeholder="e.g. Item unavailable" />;
}

/** "Not received": the customer said they paid by UPI but the money isn't in the account. */
export function RejectPaymentClaim({ slug, orderId }: { slug: string; orderId: string }) {
  return <ReasonForm id={`claim-${orderId}`} action={rejectPaymentClaim.bind(null, slug, orderId)} openLabel="Not received"
    submitLabel="Mark not received" keepLabel="Back" label="What did you find? (kept in the audit log)" placeholder="e.g. No credit in UPI app" />;
}

function newKey() {
  return crypto.randomUUID().replace(/-/g, "");
}

/** Refund (part of) an online payment through its gateway (Cashfree or Razorpay). */
export function RefundPayment({ slug, paymentId, remainingMinor, label }: { slug: string; paymentId: string; remainingMinor: number; label: string }) {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState(newKey);
  const [state, action] = useActionState<FormState, FormData>(refundOnlinePayment.bind(null, slug, paymentId), { ok: false });
  const [seen, setSeen] = useState(state);
  if (state !== seen) {
    setSeen(state);
    if (state.ok) { setKey(newKey()); setOpen(false); }
  }
  if (!open) {
    return (
      <div className="space-y-1">
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>{label}</Button>
        {state.ok && state.message && <p role="status" className="text-xs text-brand-700">{state.message}</p>}
      </div>
    );
  }
  const err = (f: string) => state.errors?.[f]?.[0];
  return (
    <form action={action} className="w-full space-y-2 rounded-lg bg-ink-50 p-3">
      <input type="hidden" name="key" value={key} />
      <div className="grid gap-2 sm:grid-cols-[8rem_1fr]">
        <div>
          <label htmlFor={`ra-${paymentId}`} className="block text-xs font-medium">Amount (₹)</label>
          <input id={`ra-${paymentId}`} name="amount" inputMode="decimal" defaultValue={(remainingMinor / 100).toFixed(2)}
            className="h-9 w-full rounded-md border border-ink-100 bg-surface px-2 text-sm" />
          {err("amount") && <p className="text-xs text-danger-600">{err("amount")}</p>}
        </div>
        <div>
          <label htmlFor={`rr-${paymentId}`} className="block text-xs font-medium">Reason (kept in the audit log)</label>
          <input id={`rr-${paymentId}`} name="reason" maxLength={300} placeholder="e.g. Item not available"
            className="h-9 w-full rounded-md border border-ink-100 bg-surface px-2 text-sm" />
          {err("reason") && <p className="text-xs text-danger-600">{err("reason")}</p>}
        </div>
      </div>
      {state.message && !state.ok && <p role="alert" className="text-xs text-danger-600">{state.message}</p>}
      <p className="text-xs text-ink-500">The money goes back to the customer&apos;s original payment method from your payment gateway balance.</p>
      <div className="flex gap-2">
        <SubmitButton size="sm" variant="danger" pendingLabel="Sending…">Refund</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Back</Button>
      </div>
    </form>
  );
}
