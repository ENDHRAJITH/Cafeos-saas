"use client";
import { Field, Input } from "@/components/ui/form";
import type { FormState } from "@/lib/validation/tenant";
import { SimpleForm } from "../simple-form";

export function LoginFields({ action }: { action: (s: FormState, fd: FormData) => Promise<FormState> }) {
  return (
    <SimpleForm action={action} submitLabel="Sign in" pendingLabel="Signing in…">
      {() => <>
        <Field id="email" label="Email"><Input id="email" name="email" type="email" autoComplete="username" required /></Field>
        <Field id="password" label="Password"><Input id="password" name="password" type="password" autoComplete="current-password" required /></Field>
      </>}
    </SimpleForm>
  );
}
