import { FormShell, SelectField, TextField, TextareaField, type FormAction } from "@/components/form-kit";
import { LineEditor, type EditorIngredient, type EditorUnit, type LineRow } from "@/components/inventory/line-editor";

export function PoForm({ action, branches, suppliers, ingredients, units, values, submitLabel }: {
  action: FormAction; branches: { id: string; name: string }[]; suppliers: { id: string; name: string }[];
  ingredients: EditorIngredient[]; units: EditorUnit[]; submitLabel: string;
  values: { branchId?: string; supplierId?: string; expectedDate?: string | null; notes?: string | null; lines: Omit<LineRow, "key">[] };
}) {
  return (
    <FormShell action={action} submitLabel={submitLabel}>
      <div className="grid gap-4 sm:grid-cols-3">
        <SelectField name="supplierId" label="Supplier" defaultValue={values.supplierId} placeholder="Choose…" options={suppliers.map((s) => ({ value: s.id, label: s.name }))} />
        <SelectField name="branchId" label="Deliver to" defaultValue={values.branchId ?? branches[0]?.id} options={branches.map((b) => ({ value: b.id, label: b.name }))} />
        <TextField name="expectedDate" label="Expected on (optional)" type="date" defaultValue={values.expectedDate ?? ""} />
      </div>
      <LineEditor ingredients={ingredients} units={units} columns={["qty", "unit", "cost", "tax"]} initial={values.lines} />
      <TextareaField name="notes" label="Note for the supplier (optional)" defaultValue={values.notes} rows={2} />
      <p className="text-xs text-ink-500">Totals are worked out when you save. Price is per the unit on each line (e.g. per kg or per dozen).</p>
    </FormShell>
  );
}
