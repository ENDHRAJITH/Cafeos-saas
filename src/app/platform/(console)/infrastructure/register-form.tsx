"use client";
import { useActionState } from "react";
import { Alert } from "@/components/ui/alert";
import { Field, Input } from "@/components/ui/form";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/validation/tenant";
import { registerSharedDataPlane } from "./actions";

export function RegisterDataPlaneForm() {
  const [state, action] = useActionState<FormState, FormData>(registerSharedDataPlane, { ok: false });
  const v = (k: string) => (state.ok ? "" : (state.values?.[k] as string | undefined));
  const e = state.errors ?? {};
  return (
    <form action={action} className="grid gap-4 sm:grid-cols-2" key={state.ok ? "reset" : "form"}>
      {state.message && <Alert tone={state.ok ? "success" : "danger"} className="sm:col-span-2">{state.message}</Alert>}
      <Field id="name" label="Name" error={e.name} hint="e.g. pool-ap-south-1-01"><Input id="name" name="name" defaultValue={v("name")} required /></Field>
      <Field id="region" label="Region" error={e.region}><Input id="region" name="region" defaultValue={v("region") ?? "ap-south-1"} /></Field>
      <Field id="apiUrl" label="Project URL" error={e.apiUrl} className="sm:col-span-2"><Input id="apiUrl" name="apiUrl" defaultValue={v("apiUrl")} placeholder="https://xxxx.supabase.co" required /></Field>
      <Field id="anonKey" label="Anon (public) key" error={e.anonKey} className="sm:col-span-2"><Input id="anonKey" name="anonKey" autoComplete="off" required /></Field>
      <Field id="serviceRoleKey" label="Service role key" error={e.serviceRoleKey} hint="Encrypted before storage; never shown again." className="sm:col-span-2">
        <Input id="serviceRoleKey" name="serviceRoleKey" type="password" autoComplete="off" required />
      </Field>
      <Field id="maxTenants" label="Max tenants" error={e.maxTenants}><Input id="maxTenants" name="maxTenants" type="number" min={1} defaultValue={v("maxTenants") ?? "200"} /></Field>
      <div className="flex items-end justify-end"><SubmitButton pendingLabel="Verifying…">Verify &amp; register</SubmitButton></div>
    </form>
  );
}
