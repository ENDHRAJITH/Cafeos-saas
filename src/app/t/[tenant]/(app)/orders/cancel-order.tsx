"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/validation/tenant";
import { cancelOrder, rejectPaymentClaim } from "./actions";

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
