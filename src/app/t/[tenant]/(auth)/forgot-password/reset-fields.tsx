"use client";
import { Field, Input } from "@/components/ui/form";
import type { FormState } from "@/lib/validation/tenant";
import { SimpleForm } from "../simple-form";

export function ResetFields({ action }: { action: (s: FormState, fd: FormData) => Promise<FormState> }) {
  return (
    <SimpleForm action={action} submitLabel="Send reset link" pendingLabel="Sending…">
      {() => <Field id="email" label="Email"><Input id="email" name="email" type="email" autoComplete="email" required /></Field>}
    </SimpleForm>
  );
}
