"use client";
import { useState } from "react";
import { CheckboxField, CheckboxGroupField, FormShell, TextField, TextareaField } from "@/components/form-kit";
import type { FormState } from "@/lib/validation/tenant";

export type CouponFormValues = {
  type: "offer" | "code"; name: string; code: string; description: string; kind: "percent" | "flat";
  percent: string; amount: string; maxDiscount: string; minOrder: string; startsOn: string; endsOn: string;
  days: string[]; fromTime: string; toTime: string; channels: string[]; branchIds: string[];
  usageLimitTotal: string; usageLimitPerCustomer: string; firstOrderOnly: boolean; isActive: boolean;
};

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** One form for automatic offers and coupon codes. Hidden fields are not posted. */
export function CouponForm({ action, values, branches, editing }: {
  action: (state: FormState, fd: FormData) => Promise<FormState>; values: CouponFormValues;
  branches: { id: string; name: string }[]; editing: boolean;
}) {
  const [type, setType] = useState(values.type);
  const [kind, setKind] = useState(values.kind);
  return (
    <FormShell action={action} submitLabel={editing ? "Save changes" : type === "offer" ? "Create offer" : "Create coupon"} className="grid gap-4 sm:grid-cols-2">
      <fieldset className="sm:col-span-2">
        <legend className="text-sm font-medium text-ink-800">Type</legend>
        <div className="mt-1 flex flex-wrap gap-4 text-sm">
          {([["offer", "Offer — applied by itself, no code needed"], ["code", "Coupon code — customer or cashier types it"]] as const).map(([v, l]) => (
            <label key={v} className="flex items-center gap-2">
              <input type="radio" name="type" value={v} checked={type === v} disabled={editing && type !== v} onChange={() => setType(v)} className="accent-brand-700" />{l}
            </label>
          ))}
        </div>
      </fieldset>
      <TextField name="name" label={type === "offer" ? "Offer name (shown to customers)" : "Name (shown on the bill)"} defaultValue={values.name} maxLength={80} placeholder={type === "offer" ? "Happy hour" : "Diwali 10% off"} />
      {type === "code"
        ? <TextField name="code" label="Code" defaultValue={values.code} maxLength={32} placeholder="DIWALI10" autoComplete="off" hint="Letters, numbers, - or _" />
        : <div className="hidden sm:block" />}
      <TextareaField name="description" label="Description (optional)" defaultValue={values.description} rows={2} className="sm:col-span-2" />

      <fieldset className="sm:col-span-2">
        <legend className="text-sm font-medium text-ink-800">Discount</legend>
        <div className="mt-1 flex gap-4 text-sm">
          <label className="flex items-center gap-2"><input type="radio" name="kind" value="percent" checked={kind === "percent"} onChange={() => setKind("percent")} className="accent-brand-700" />Percent off</label>
          <label className="flex items-center gap-2"><input type="radio" name="kind" value="flat" checked={kind === "flat"} onChange={() => setKind("flat")} className="accent-brand-700" />Amount off (₹)</label>
        </div>
      </fieldset>
      {kind === "percent" ? <>
        <TextField name="percent" label="Percent off" defaultValue={values.percent} inputMode="decimal" placeholder="10" />
        <TextField name="maxDiscount" label="Maximum discount ₹ (optional)" defaultValue={values.maxDiscount} inputMode="decimal" placeholder="100" />
      </> : <>
        <TextField name="amount" label="Amount off ₹" defaultValue={values.amount} inputMode="decimal" placeholder="50" />
        <div className="hidden sm:block" />
      </>}
      <TextField name="minOrder" label="Minimum bill ₹ (optional)" defaultValue={values.minOrder} inputMode="decimal" placeholder="300" hint="Item total before tax" />
      <div className="hidden sm:block" />

      <TextField name="startsOn" label="Starts on (optional)" type="date" defaultValue={values.startsOn} />
      <TextField name="endsOn" label="Ends on (optional, inclusive)" type="date" defaultValue={values.endsOn} />
      <CheckboxGroupField name="days" label="Days (none ticked = every day)" className="sm:col-span-2" defaultValues={values.days}
        options={DAYS.map((d, i) => ({ value: String(i), label: d }))} />
      <TextField name="fromTime" label="From time (optional)" type="time" defaultValue={values.fromTime} hint="e.g. 15:00 for a happy hour" />
      <TextField name="toTime" label="To time" type="time" defaultValue={values.toTime} hint="Can pass midnight (22:00 → 02:00)" />

      <CheckboxGroupField name="channels" label="Where" defaultValues={values.channels}
        options={[{ value: "qr", label: "QR orders (customers' phones)" }, { value: "pos", label: "POS billing (counter)" }]} />
      {branches.length > 1 && (
        <CheckboxGroupField name="branchIds" label="Branches (none ticked = all)" defaultValues={values.branchIds}
          options={branches.map((b) => ({ value: b.id, label: b.name }))} />
      )}
      <TextField name="usageLimitTotal" label="Total uses allowed (optional)" defaultValue={values.usageLimitTotal} inputMode="numeric" placeholder="100" />
      <TextField name="usageLimitPerCustomer" label="Uses per customer (optional)" defaultValue={values.usageLimitPerCustomer} inputMode="numeric" placeholder="1"
        hint="Needs the customer's mobile number" />
      <CheckboxField name="firstOrderOnly" label="First order only" hint="For customers ordering for the first time (by mobile number)" defaultChecked={values.firstOrderOnly} />
      <CheckboxField name="isActive" label="Active" defaultChecked={values.isActive} />
    </FormShell>
  );
}
