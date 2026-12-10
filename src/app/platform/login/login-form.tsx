"use client";
import { useActionState } from "react";
import { Alert } from "@/components/ui/alert";
import { Field, Input } from "@/components/ui/form";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/validation/tenant";

export function LoginForm({ action }: { action: (s: FormState, fd: FormData) => Promise<FormState> }) {
  const [state, formAction] = useActionState(action, { ok: false });
  return (
    <form action={formAction} className="grid gap-4">
      {state.message && <Alert tone="danger">{state.message}</Alert>}
      <Field id="email" label="Email"><Input id="email" name="email" type="email" autoComplete="username" required /></Field>
      <Field id="password" label="Password"><Input id="password" name="password" type="password" autoComplete="current-password" required minLength={8} /></Field>
      <SubmitButton className="w-full" pendingLabel="Signing in…">Sign in</SubmitButton>
    </form>
  );
}
