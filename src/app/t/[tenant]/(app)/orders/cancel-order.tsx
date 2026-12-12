"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/validation/tenant";
import { cancelOrder } from "./actions";

/** "Cancel" button that asks for the reason the customer will see. */
export function CancelOrder({ slug, orderId }: { slug: string; orderId: string }) {
  const [open, setOpen] = useState(false);
  const [state, action] = useActionState<FormState, FormData>(cancelOrder.bind(null, slug, orderId), { ok: false });
  if (!open) return <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Cancel order</Button>;
  return (
    <form action={action} className="w-full space-y-2 rounded-lg bg-ink-50 p-3">
      <label htmlFor={`reason-${orderId}`} className="block text-xs font-medium">Reason (shown to the customer)</label>
      <input id={`reason-${orderId}`} name="reason" required minLength={3} maxLength={300} placeholder="e.g. Item unavailable"
        className="h-9 w-full rounded-md border border-ink-100 bg-white px-2 text-sm" />
      {(state.errors?.reason?.[0] || state.message) && (
        <p role="alert" className={state.ok ? "text-xs text-brand-700" : "text-xs text-danger-600"}>{state.errors?.reason?.[0] ?? state.message}</p>
      )}
      <div className="flex gap-2">
        <SubmitButton size="sm" variant="danger">Cancel order</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Keep order</Button>
      </div>
    </form>
  );
}
