"use client";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Textarea } from "@/components/ui/form";
import { SubmitButton } from "@/components/ui/submit-button";
import { Alert } from "@/components/ui/alert";
import type { FormState } from "@/lib/validation/tenant";

/** Inline "requires a reason" form for destructive admin actions (reject, suspend). */
export function ReasonForm({
  action, tenantId, label, submitLabel, variant = "danger",
}: { action: (s: FormState, fd: FormData) => Promise<FormState>; tenantId: string; label: string; submitLabel: string; variant?: "danger" | "outline" }) {
  const [open, setOpen] = useState(false);
  const [state, formAction] = useActionState(action, { ok: false });
  if (state.ok) return <Alert tone="success">{state.message}</Alert>;
  if (!open) return <Button variant={variant === "danger" ? "outline" : variant} onClick={() => setOpen(true)}>{label}</Button>;
  return (
    <form action={formAction} className="grid w-full gap-3 rounded-lg border border-ink-100 bg-ink-50 p-4">
      <input type="hidden" name="tenantId" value={tenantId} />
      {state.message && <Alert tone="danger">{state.message}</Alert>}
      <Field id={`reason-${label}`} label="Reason (shared with the business owner)" error={state.errors?.reason}>
        <Textarea id={`reason-${label}`} name="reason" required minLength={5} maxLength={500} />
      </Field>
      <div className="flex gap-2">
        <SubmitButton variant={variant}>{submitLabel}</SubmitButton>
        <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </form>
  );
}
