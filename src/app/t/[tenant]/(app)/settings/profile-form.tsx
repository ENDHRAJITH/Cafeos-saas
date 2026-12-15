"use client";
import { useActionState } from "react";
import { Alert } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/validation/tenant";

export type ProfileValues = Record<string, string | boolean>;

const READY_MODES = [
  ["counter", "Counter pickup — show ready order numbers on the pickup screen"],
  ["whatsapp", "WhatsApp — message the customer when the order is ready"],
  ["table_delivery", "Table delivery — alert staff to take the order to the table"],
  ["combined", "Combined — WhatsApp the customer and alert staff"],
] as const;

export function ProfileForm({ action, initial, canEdit }: { action: (s: FormState, fd: FormData) => Promise<FormState>; initial: ProfileValues; canEdit: boolean }) {
  const [state, formAction] = useActionState(action, { ok: false });
  const v = { ...initial, ...(state.values as ProfileValues | undefined) };
  const e = state.errors ?? {};
  const s = (k: string) => (typeof v[k] === "string" ? (v[k] as string) : "");
  return (
    <form action={formAction} className="space-y-6">
      {state.message && <Alert tone={state.ok ? "success" : "danger"}>{state.message}</Alert>}
      {!canEdit && <Alert tone="info">You can view these settings. Ask the owner or an admin to change them.</Alert>}
      <fieldset disabled={!canEdit} className="space-y-6">
        <Card>
          <CardHeader><CardTitle>Business details</CardTitle><CardDescription>Shown on receipts and the customer menu.</CardDescription></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field id="displayName" label="Display name" error={e.displayName}><Input id="displayName" name="displayName" defaultValue={s("displayName")} required /></Field>
            <Field id="legalName" label="Legal name (optional)" error={e.legalName}><Input id="legalName" name="legalName" defaultValue={s("legalName")} /></Field>
            <Field id="taxRegistrationNo" label="GSTIN / tax number (optional)" hint="Leave blank if you don't have one. Add it any time." error={e.taxRegistrationNo}><Input id="taxRegistrationNo" name="taxRegistrationNo" defaultValue={s("taxRegistrationNo")} /></Field>
            <Field id="phone" label="Phone" error={e.phone} hint="+91…"><Input id="phone" name="phone" type="tel" defaultValue={s("phone")} /></Field>
            <Field id="email" label="Email" error={e.email}><Input id="email" name="email" type="email" defaultValue={s("email")} /></Field>
            <Field id="timezone" label="Time zone" error={e.timezone}><Input id="timezone" name="timezone" defaultValue={s("timezone")} required /></Field>
            <Field id="addressLine1" label="Address" error={e.addressLine1} className="sm:col-span-2"><Input id="addressLine1" name="addressLine1" defaultValue={s("addressLine1")} /></Field>
            <Field id="addressLine2" label="Address line 2" error={e.addressLine2} className="sm:col-span-2"><Input id="addressLine2" name="addressLine2" defaultValue={s("addressLine2")} /></Field>
            <Field id="city" label="City" error={e.city}><Input id="city" name="city" defaultValue={s("city")} /></Field>
            <Field id="state" label="State" error={e.state}><Input id="state" name="state" defaultValue={s("state")} /></Field>
            <Field id="postalCode" label="PIN code" error={e.postalCode}><Input id="postalCode" name="postalCode" defaultValue={s("postalCode")} /></Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Operations</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field id="orderReadyMode" label="When an order is ready" error={e.orderReadyMode} className="sm:col-span-2">
              <Select id="orderReadyMode" name="orderReadyMode" defaultValue={s("orderReadyMode")}>
                {READY_MODES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
              </Select>
            </Field>
            <Field id="inventoryDeductionStage" label="Deduct ingredients from stock" error={e.inventoryDeductionStage}>
              <Select id="inventoryDeductionStage" name="inventoryDeductionStage" defaultValue={s("inventoryDeductionStage")}>
                <option value="on_completed">When the order is completed</option>
                <option value="on_confirmed">When the order is confirmed (paid)</option>
                <option value="disabled">Don&apos;t track automatically</option>
              </Select>
            </Field>
            <div className="flex flex-col justify-end gap-2 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" name="pricesIncludeTax" defaultChecked={Boolean(v.pricesIncludeTax)} className="size-4 accent-brand-700" />Menu prices include tax</label>
              <label className="flex items-center gap-2"><input type="checkbox" name="allowNegativeStock" defaultChecked={Boolean(v.allowNegativeStock)} className="size-4 accent-brand-700" />Allow selling when stock reaches zero</label>
            </div>
            <Field id="receiptFooter" label="Receipt footer" error={e.receiptFooter} className="sm:col-span-2"><Textarea id="receiptFooter" name="receiptFooter" rows={2} defaultValue={s("receiptFooter")} /></Field>
          </CardContent>
          {canEdit && <CardFooter><SubmitButton pendingLabel="Saving…">Save settings</SubmitButton></CardFooter>}
        </Card>
      </fieldset>
    </form>
  );
}
