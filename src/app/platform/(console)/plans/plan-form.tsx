"use client";
import { useActionState } from "react";
import Link from "next/link";
import { Alert } from "@/components/ui/alert";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { SubmitButton } from "@/components/ui/submit-button";
import { buttonVariants } from "@/components/ui/button";
import { FEATURES, INFRASTRUCTURE_LABEL, type FeatureKey } from "@/domain/plans/features";
import type { FormState } from "@/lib/validation/tenant";
import { savePlan } from "./actions";

export type PlanFormValues = {
  id?: string; code: string; name: string; description: string; tier: string; infrastructureModel: string; currency: string;
  priceMonthly: string; priceAnnual: string; trialDays: string; gracePeriodDays: string; features: string[];
  limitBranches: string; limitStaff: string; limitProducts: string; limitTables: string; sortOrder: string; isPublic: boolean; isActive: boolean;
};

export function PlanForm({ initial }: { initial: PlanFormValues }) {
  const [state, action] = useActionState<FormState, FormData>(savePlan, { ok: false });
  const values = { ...initial, ...(state.values as Partial<PlanFormValues> | undefined) };
  const e = state.errors ?? {};
  return (
    <form action={action} className="space-y-6">
      {initial.id && <input type="hidden" name="id" value={initial.id} />}
      {state.message && <Alert tone="danger">{state.message}</Alert>}
      <Card>
        <CardHeader><CardTitle>Plan</CardTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <Field id="name" label="Name" error={e.name}><Input id="name" name="name" defaultValue={values.name} required /></Field>
          <Field id="code" label="Code" error={e.code} hint="Stable identifier used in links, e.g. starter"><Input id="code" name="code" defaultValue={values.code} required /></Field>
          <Field id="description" label="Description" error={e.description} className="sm:col-span-2"><Textarea id="description" name="description" defaultValue={values.description} rows={2} /></Field>
          <Field id="tier" label="Tier" error={e.tier}>
            <Select id="tier" name="tier" defaultValue={values.tier}><option value="starter">Starter</option><option value="professional">Professional</option><option value="enterprise">Enterprise</option></Select>
          </Field>
          <Field id="infrastructureModel" label="Infrastructure" error={e.infrastructureModel}>
            <Select id="infrastructureModel" name="infrastructureModel" defaultValue={values.infrastructureModel}>
              {Object.entries(INFRASTRUCTURE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </Field>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Pricing</CardTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-4">
          <Field id="currency" label="Currency" error={e.currency}><Input id="currency" name="currency" defaultValue={values.currency} maxLength={3} required /></Field>
          <Field id="priceMonthly" label="Monthly price" error={e.priceMonthly} hint="Blank = not offered"><Input id="priceMonthly" name="priceMonthly" inputMode="decimal" defaultValue={values.priceMonthly} /></Field>
          <Field id="priceAnnual" label="Annual price" error={e.priceAnnual} hint="Blank = not offered"><Input id="priceAnnual" name="priceAnnual" inputMode="decimal" defaultValue={values.priceAnnual} /></Field>
          <Field id="trialDays" label="Trial days" error={e.trialDays}><Input id="trialDays" name="trialDays" type="number" min={0} max={90} defaultValue={values.trialDays} /></Field>
          <Field id="gracePeriodDays" label="Grace period (days)" error={e.gracePeriodDays} hint="Read-only access after non-payment"><Input id="gracePeriodDays" name="gracePeriodDays" type="number" min={0} max={60} defaultValue={values.gracePeriodDays} /></Field>
          <Field id="sortOrder" label="Display order" error={e.sortOrder}><Input id="sortOrder" name="sortOrder" type="number" min={0} defaultValue={values.sortOrder} /></Field>
          <div className="flex flex-col justify-end gap-2 text-sm sm:col-span-2">
            <label className="flex items-center gap-2"><input type="checkbox" name="isPublic" defaultChecked={values.isPublic} className="size-4 accent-brand-700" />Shown on the public pricing page</label>
            <label className="flex items-center gap-2"><input type="checkbox" name="isActive" defaultChecked={values.isActive} className="size-4 accent-brand-700" />Open for new subscriptions</label>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Limits</CardTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-4">
          {(["limitBranches", "limitStaff", "limitProducts", "limitTables"] as const).map((k) => (
            <Field key={k} id={k} label={k.replace("limit", "")} error={e[k]} hint="Blank = unlimited">
              <Input id={k} name={k} inputMode="numeric" defaultValue={values[k]} />
            </Field>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Features</CardTitle></CardHeader>
        <CardContent className="grid gap-2 sm:grid-cols-3">
          {(Object.keys(FEATURES) as FeatureKey[]).map((f) => (
            <label key={f} className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="features" value={f} defaultChecked={values.features.includes(f)} className="size-4 accent-brand-700" />
              {FEATURES[f]}
            </label>
          ))}
        </CardContent>
        <CardFooter>
          <Link href="/platform/plans" className={buttonVariants({ variant: "ghost" })}>Cancel</Link>
          <SubmitButton pendingLabel="Saving…">Save plan</SubmitButton>
        </CardFooter>
      </Card>
    </form>
  );
}
