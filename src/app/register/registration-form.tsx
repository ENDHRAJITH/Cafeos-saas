"use client";

import { useActionState, useState, useTransition } from "react";
import { CheckCircle2, MailCheck } from "lucide-react";
import { Field, Input, Select } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { SubmitButton } from "@/components/ui/submit-button";
import { slugify } from "@/domain/tenancy/host";
import { formatMoney } from "@/domain/money";
import type { FormState } from "@/lib/validation/tenant";
import { checkSlugAvailable, registerTenant } from "./actions";

type Plan = { code: string; name: string; currency: string; price_monthly_minor: number | null; price_annual_minor: number | null; trial_days: number };

export function RegistrationForm({ plans, defaultPlan, rootDomain }: { plans: Plan[]; defaultPlan?: string; rootDomain: string }) {
  const [state, action] = useActionState<FormState, FormData>(registerTenant, { ok: false });
  const v = (k: string) => (state.values?.[k] as string | undefined) ?? undefined;
  const [slug, setSlug] = useState(v("slug") ?? "");
  const [slugTouched, setSlugTouched] = useState(false);
  const [slugStatus, setSlugStatus] = useState<"idle" | "available" | "taken" | "invalid">("idle");
  const [, startTransition] = useTransition();

  if (state.ok) {
    return (
      <div className="flex flex-col items-center gap-4 py-10 text-center">
        <div className="grid size-14 place-items-center rounded-full bg-brand-50 text-brand-700"><MailCheck className="size-7" aria-hidden /></div>
        <h2 className="text-xl font-semibold">Registration received</h2>
        <p className="max-w-md text-sm text-ink-500">
          Our team will review your application. Once approved we set up your workspace and send an invitation to{" "}
          <strong className="text-ink-900">{state.message}</strong> to create your password.
        </p>
      </div>
    );
  }

  const check = (s: string) => startTransition(async () => setSlugStatus(s.length >= 3 ? await checkSlugAvailable(s) : "idle"));

  return (
    <form action={action} className="grid gap-5" noValidate>
      {state.message && <Alert tone="danger">{state.message}</Alert>}

      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-2 text-sm font-semibold text-ink-900 sm:col-span-2">Your business</legend>
        <Field id="businessName" label="Business name" error={state.errors?.businessName} className="sm:col-span-2">
          <Input id="businessName" name="businessName" required defaultValue={v("businessName")} autoComplete="organization"
            onChange={(e) => { if (!slugTouched) { const s = slugify(e.target.value); setSlug(s); setSlugStatus("idle"); } }}
            onBlur={() => !slugTouched && slug && check(slug)} aria-invalid={!!state.errors?.businessName} />
        </Field>
        <Field id="slug" label="Web address" error={state.errors?.slug} className="sm:col-span-2"
          hint={slugStatus === "available" ? <span className="inline-flex items-center gap-1 text-brand-700"><CheckCircle2 className="size-3.5" />Available</span>
            : slugStatus === "taken" ? <span className="text-danger-600">Already taken</span>
            : `Your customers will order at ${slug || "your-cafe"}.${rootDomain}`}>
          <div className="flex items-center rounded-lg border border-ink-100 bg-surface focus-within:border-brand-600 focus-within:ring-2 focus-within:ring-brand-100">
            <input id="slug" name="slug" required value={slug} aria-invalid={!!state.errors?.slug || slugStatus === "taken"}
              onChange={(e) => { setSlugTouched(true); setSlug(e.target.value.toLowerCase()); setSlugStatus("idle"); }}
              onBlur={() => slug && check(slug)}
              className="h-10 min-w-0 flex-1 rounded-l-lg bg-transparent px-3 text-sm focus:outline-none" />
            <span className="pr-3 text-sm text-ink-500">.{rootDomain}</span>
          </div>
        </Field>
        <Field id="businessType" label="Type" error={state.errors?.businessType}>
          <Select id="businessType" name="businessType" defaultValue={v("businessType") ?? "cafe"}>
            <option value="cafe">Cafe</option><option value="restaurant">Restaurant</option><option value="bakery">Bakery</option>
            <option value="juice_shop">Juice shop</option><option value="cloud_kitchen">Cloud kitchen</option>
            <option value="food_truck">Food truck</option><option value="other">Other</option>
          </Select>
        </Field>
        <Field id="city" label="City" error={state.errors?.city}>
          <Input id="city" name="city" required defaultValue={v("city")} autoComplete="address-level2" aria-invalid={!!state.errors?.city} />
        </Field>
      </fieldset>

      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-2 text-sm font-semibold text-ink-900 sm:col-span-2">Owner</legend>
        <Field id="ownerName" label="Full name" error={state.errors?.ownerName} className="sm:col-span-2">
          <Input id="ownerName" name="ownerName" required defaultValue={v("ownerName")} autoComplete="name" aria-invalid={!!state.errors?.ownerName} />
        </Field>
        <Field id="ownerEmail" label="Email" error={state.errors?.ownerEmail}>
          <Input id="ownerEmail" name="ownerEmail" type="email" required defaultValue={v("ownerEmail")} autoComplete="email" aria-invalid={!!state.errors?.ownerEmail} />
        </Field>
        <Field id="ownerPhone" label="Mobile" error={state.errors?.ownerPhone} hint="With country code, e.g. +919876543210">
          <Input id="ownerPhone" name="ownerPhone" type="tel" required defaultValue={v("ownerPhone") ?? "+91"} autoComplete="tel" aria-invalid={!!state.errors?.ownerPhone} />
        </Field>
      </fieldset>

      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-2 text-sm font-semibold text-ink-900 sm:col-span-2">Plan</legend>
        <Field id="planCode" label="Plan" error={state.errors?.planCode}>
          <Select id="planCode" name="planCode" defaultValue={v("planCode") ?? defaultPlan ?? plans[0]?.code}>
            {plans.map((p) => (
              <option key={p.code} value={p.code}>
                {p.name}{p.price_monthly_minor !== null ? ` — ${formatMoney(p.price_monthly_minor, p.currency)}/mo` : ""}{p.trial_days ? ` · ${p.trial_days}-day trial` : ""}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="billingCycle" label="Billing" error={state.errors?.billingCycle}>
          <Select id="billingCycle" name="billingCycle" defaultValue={v("billingCycle") ?? "monthly"}>
            <option value="monthly">Monthly</option><option value="annual">Annual</option>
          </Select>
        </Field>
      </fieldset>

      {/* honeypot */}
      <div aria-hidden className="absolute -left-[9999px] h-0 overflow-hidden">
        <label htmlFor="website">Website</label><input id="website" name="website" tabIndex={-1} autoComplete="off" />
      </div>

      <Field id="acceptTerms" label="" error={state.errors?.acceptTerms}>
        <label className="flex items-start gap-2 text-sm text-ink-700">
          <input id="acceptTerms" name="acceptTerms" type="checkbox" className="mt-0.5 size-4 accent-brand-700" required />
          I agree to the Terms of Service and Privacy Policy, and confirm I am authorised to register this business.
        </label>
      </Field>

      <SubmitButton size="lg" pendingLabel="Submitting…">Submit registration</SubmitButton>
    </form>
  );
}
