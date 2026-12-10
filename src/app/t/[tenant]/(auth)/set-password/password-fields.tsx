"use client";
import { Field, Input } from "@/components/ui/form";
import type { FormState } from "@/lib/validation/tenant";
import { SimpleForm } from "../simple-form";

export function PasswordFields({ action }: { action: (s: FormState, fd: FormData) => Promise<FormState> }) {
  return (
    <SimpleForm action={action} submitLabel="Save password" pendingLabel="Saving…">
      {(s) => <>
        <Field id="password" label="New password" error={s.errors?.password}><Input id="password" name="password" type="password" autoComplete="new-password" required minLength={10} /></Field>
        <Field id="confirm" label="Confirm password" error={s.errors?.confirm}><Input id="confirm" name="confirm" type="password" autoComplete="new-password" required /></Field>
      </>}
    </SimpleForm>
  );
}
