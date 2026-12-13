"use client";
import { useActionState, useState, useTransition } from "react";
import { KeyRound, Smartphone } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/validation/tenant";
import { startMfaEnrollment, verifyMfa, type Enrollment } from "./actions";

export function CodeForm({ factorId, submitLabel = "Verify" }: { factorId: string; submitLabel?: string }) {
  const [state, action] = useActionState<FormState, FormData>(verifyMfa, { ok: false });
  return (
    <form action={action} className="grid gap-4">
      {state.message && <Alert tone="danger">{state.message}</Alert>}
      <input type="hidden" name="factorId" value={factorId} />
      <Field id="code" label="6-digit code">
        <Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6}
               required autoFocus className="text-center font-mono text-lg tracking-[0.4em]" />
      </Field>
      <SubmitButton className="w-full" pendingLabel="Checking…">{submitLabel}</SubmitButton>
    </form>
  );
}

export function EnrollPanel() {
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [pending, start] = useTransition();

  if (!enrollment?.ok) {
    return (
      <div className="grid gap-4">
        {enrollment && !enrollment.ok && <Alert tone="danger">{enrollment.message}</Alert>}
        <ol className="grid gap-2 text-sm text-ink-600">
          <li className="flex gap-2"><Smartphone className="mt-0.5 size-4 shrink-0 text-brand-600" />Install an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy…).</li>
          <li className="flex gap-2"><KeyRound className="mt-0.5 size-4 shrink-0 text-brand-600" />Scan the QR code we show next, then type the 6-digit code.</li>
        </ol>
        <Button type="button" disabled={pending} onClick={() => start(async () => setEnrollment(await startMfaEnrollment()))}>
          {pending ? "Preparing…" : "Set up authenticator"}
        </Button>
      </div>
    );
  }
  return (
    <div className="grid gap-5">
      <div className="grid place-items-center rounded-lg border border-ink-100 bg-surface p-4">
        {/* eslint-disable-next-line @next/next/no-img-element -- data: URI SVG from Supabase Auth */}
        <img src={enrollment.qr} alt="QR code for your authenticator app" width={176} height={176} className="size-44" />
      </div>
      <details className="text-sm text-ink-600">
        <summary className="cursor-pointer select-none">Can&apos;t scan? Enter the key by hand</summary>
        <code className="mt-2 block break-all rounded-md bg-ink-50 px-3 py-2 font-mono text-xs text-ink-800">{enrollment.secret}</code>
      </details>
      <CodeForm factorId={enrollment.factorId} submitLabel="Turn on and continue" />
    </div>
  );
}
