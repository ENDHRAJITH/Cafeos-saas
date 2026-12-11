"use client";
import { useActionState, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Input } from "@/components/ui/form";
import { SubmitButton } from "@/components/ui/submit-button";
import { WEEKDAYS } from "@/lib/validation/management";
import type { FormAction } from "@/components/form-kit";

export type DayHours = { open: boolean; from: string; to: string };

export function HoursForm({ action, initial, disabled }: { action: FormAction; initial: DayHours[]; disabled?: boolean }) {
  const [state, formAction] = useActionState(action, { ok: false });
  const [days, setDays] = useState(initial);
  return (
    <form action={formAction} className="space-y-3">
      {state.message && <Alert tone={state.ok ? "success" : "danger"}>{state.message}</Alert>}
      <fieldset disabled={disabled} className="divide-y divide-ink-100 rounded-lg border border-ink-100">
        {WEEKDAYS.map((name, d) => {
          const day = days[d];
          const err = state.errors?.[`day_${d}`]?.[0];
          return (
            <div key={name} className="flex flex-wrap items-center gap-3 px-3 py-2">
              <label className="flex w-36 items-center gap-2 text-sm font-medium">
                <input type="checkbox" name={`day_${d}_open`} checked={day.open} className="size-4 accent-brand-700"
                  onChange={(e) => setDays(days.map((x, i) => (i === d ? { ...x, open: e.target.checked } : x)))} />
                {name}
              </label>
              {day.open ? (
                <div className="flex items-center gap-2 text-sm">
                  <Input type="time" name={`day_${d}_from`} defaultValue={day.from} className="w-32" aria-label={`${name} opens`} />
                  <span className="text-ink-500">to</span>
                  <Input type="time" name={`day_${d}_to`} defaultValue={day.to} className="w-32" aria-label={`${name} closes`} />
                </div>
              ) : (
                <span className="text-sm text-ink-500">Closed</span>
              )}
              {err && <span className="text-xs text-danger-600" role="alert">{err}</span>}
            </div>
          );
        })}
      </fieldset>
      <p className="text-xs text-ink-500">A closing time earlier than the opening time means the branch closes after midnight.</p>
      {!disabled && <SubmitButton pendingLabel="Saving…">Save hours</SubmitButton>}
    </form>
  );
}
