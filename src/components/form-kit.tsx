"use client";
/**
 * Small form toolkit around useActionState: field components read their
 * error and last-submitted value from context, so a failed submit keeps
 * what the user typed and shows errors next to each field.
 */
import { createContext, useActionState, useContext, type ReactNode } from "react";
import { Alert } from "@/components/ui/alert";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { SubmitButton } from "@/components/ui/submit-button";
import { cn } from "@/lib/utils";
import type { FormState } from "@/lib/validation/tenant";

type Ctx = { state: FormState; disabled: boolean };
const FormCtx = createContext<Ctx>({ state: { ok: false }, disabled: false });

export type FormAction = (state: FormState, fd: FormData) => Promise<FormState>;

export function FormShell({
  action, children, submitLabel = "Save", pendingLabel = "Saving…", className, disabled = false, footer, hideSubmit, inline = false,
}: {
  action: FormAction; children: ReactNode; submitLabel?: string; pendingLabel?: string;
  /** Applied to the field area (e.g. a grid). */
  className?: string;
  disabled?: boolean; footer?: ReactNode; hideSubmit?: boolean;
  /** Fields and the submit button on one wrapping row. */
  inline?: boolean;
}) {
  // React resets a form after every action, which would wipe what was typed.
  // Each submit gets a sequence number; the fields remount with it, so they
  // pick up the values the action returned (or the fresh defaults on success).
  const [state, formAction] = useActionState<FormState & { seq?: number }, FormData>(
    async (prev, fd) => ({ ...(await action(prev, fd)), seq: (prev.seq ?? 0) + 1 }), { ok: false });
  const submit = !disabled && !hideSubmit && (
    <div className={cn("flex items-center gap-3", inline ? "pb-0.5" : "pt-1")}>
      <SubmitButton pendingLabel={pendingLabel} variant={inline ? "secondary" : undefined}>{submitLabel}</SubmitButton>
      {footer}
    </div>
  );
  return (
    <FormCtx.Provider value={{ state, disabled }}>
      <form action={formAction} className={inline ? "flex flex-wrap items-end gap-3" : "space-y-4"} noValidate>
        {(state.message || (!state.ok && state.errors && Object.keys(state.errors).length > 0)) && (
          <Alert tone={state.ok ? "success" : "danger"} className={inline ? "basis-full" : undefined}>
            {state.message ?? "Some fields need attention. Please check the form."}
          </Alert>
        )}
        <fieldset key={state.seq ?? 0} disabled={disabled} className={inline ? cn("contents", className) : cn("space-y-4", className)}>{children}</fieldset>
        {submit}
      </form>
    </FormCtx.Provider>
  );
}

function useFieldState(name: string, fallback: unknown) {
  const { state } = useContext(FormCtx);
  const submitted = state.ok ? undefined : state.values?.[name];
  return { error: state.errors?.[name], value: submitted ?? fallback };
}

type Base = { name: string; label: string; hint?: ReactNode; className?: string; required?: boolean };

export function TextField({ name, label, hint, className, defaultValue, ...rest }: Base & { defaultValue?: string | number | null; type?: string; placeholder?: string; inputMode?: "text" | "decimal" | "numeric" | "tel" | "email"; maxLength?: number; autoComplete?: string; pattern?: string }) {
  const f = useFieldState(name, defaultValue ?? "");
  return (
    <Field id={name} label={label} hint={hint} error={f.error} className={className}>
      <Input id={name} name={name} defaultValue={String(f.value ?? "")} aria-invalid={f.error ? true : undefined} {...rest} />
    </Field>
  );
}

export function MoneyField({ name, label, hint, className, defaultMinor, required, placeholder }: Base & { defaultMinor?: number | null; placeholder?: string }) {
  const f = useFieldState(name, defaultMinor == null ? "" : (defaultMinor / 100).toFixed(2));
  return (
    <Field id={name} label={label} hint={hint} error={f.error} className={className}>
      <div className="relative">
        <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-ink-500">₹</span>
        <Input id={name} name={name} inputMode="decimal" className="pl-7" defaultValue={String(f.value ?? "")} required={required} placeholder={placeholder ?? "0.00"} aria-invalid={f.error ? true : undefined} />
      </div>
    </Field>
  );
}

export function TextareaField({ name, label, hint, className, defaultValue, rows = 3 }: Base & { defaultValue?: string | null; rows?: number }) {
  const f = useFieldState(name, defaultValue ?? "");
  return (
    <Field id={name} label={label} hint={hint} error={f.error} className={className}>
      <Textarea id={name} name={name} rows={rows} defaultValue={String(f.value ?? "")} />
    </Field>
  );
}

export function SelectField({ name, label, hint, className, defaultValue, options, placeholder }: Base & { defaultValue?: string | null; options: { value: string; label: string }[]; placeholder?: string }) {
  const f = useFieldState(name, defaultValue ?? "");
  return (
    <Field id={name} label={label} hint={hint} error={f.error} className={className}>
      <Select id={name} name={name} defaultValue={String(f.value ?? "")}>
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </Select>
    </Field>
  );
}

export function CheckboxField({ name, label, hint, className, defaultChecked }: Omit<Base, "required"> & { defaultChecked?: boolean }) {
  const f = useFieldState(name, defaultChecked ?? false);
  return (
    <div className={cn("flex items-start gap-2 text-sm", className)}>
      <input id={name} type="checkbox" name={name} defaultChecked={Boolean(f.value)} className="mt-0.5 size-4 accent-brand-700" />
      <label htmlFor={name} className="leading-tight">
        <span className="font-medium text-ink-800">{label}</span>
        {hint && <span className="block text-xs text-ink-500">{hint}</span>}
        {f.error && <span className="block text-xs text-danger-600" role="alert">{f.error[0]}</span>}
      </label>
    </div>
  );
}

/** A group of checkboxes posting repeated values under one name. */
export function CheckboxGroupField({ name, label, hint, className, options, defaultValues }: Omit<Base, "required"> & { options: { value: string; label: string; hint?: string }[]; defaultValues?: string[] }) {
  const f = useFieldState(name, defaultValues ?? []);
  const selected = new Set(Array.isArray(f.value) ? (f.value as string[]) : []);
  return (
    <fieldset className={cn("space-y-2", className)}>
      <legend className="text-sm font-medium text-ink-800">{label}</legend>
      {hint && <p className="text-xs text-ink-500">{hint}</p>}
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map((o) => (
          <label key={o.value} className="flex items-start gap-2 text-sm">
            <input type="checkbox" name={name} value={o.value} defaultChecked={selected.has(o.value)} className="mt-0.5 size-4 accent-brand-700" />
            <span className="leading-tight">{o.label}{o.hint && <span className="block text-xs text-ink-500">{o.hint}</span>}</span>
          </label>
        ))}
      </div>
      {f.error && <p className="text-xs text-danger-600" role="alert">{f.error[0]}</p>}
    </fieldset>
  );
}
