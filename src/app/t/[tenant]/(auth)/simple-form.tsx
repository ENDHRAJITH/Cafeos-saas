"use client";
import { useActionState, type ReactNode } from "react";
import { Alert } from "@/components/ui/alert";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/validation/tenant";

/** Generic auth form: renders children fields, shows message/errors, submits to a bound server action. */
export function SimpleForm({
  action, submitLabel, pendingLabel, children,
}: { action: (s: FormState, fd: FormData) => Promise<FormState>; submitLabel: string; pendingLabel?: string; children: (s: FormState) => ReactNode }) {
  const [state, formAction] = useActionState(action, { ok: false });
  return (
    <form action={formAction} className="grid gap-4">
      {state.message && <Alert tone={state.ok ? "success" : "danger"}>{state.message}</Alert>}
      {children(state)}
      <SubmitButton className="w-full" pendingLabel={pendingLabel}>{submitLabel}</SubmitButton>
    </form>
  );
}
