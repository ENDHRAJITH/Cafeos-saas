import { CheckboxField, FormShell, MoneyField, SelectField, TextareaField, TextField, type FormAction } from "@/components/form-kit";
import { FOOD_TYPES, FOOD_TYPE_LABEL } from "@/lib/validation/management";
import type { SupabaseClient } from "@supabase/supabase-js";

export type ProductRow = {
  id: string; name: string; description: string | null; category_id: string; base_price_minor: number; food_type: string;
  sku: string | null; allergens: string[]; tags: string[]; prep_time_minutes: number | null; tax_setting_id: string | null;
  kitchen_station_id: string | null; sort_order: number; is_available: boolean; is_featured: boolean; is_seasonal: boolean; image_path: string | null;
};
export type Option = { value: string; label: string };
export type ProductOptions = { categories: Option[]; taxes: Option[]; stations: Option[] };

export async function loadProductOptions(db: SupabaseClient, tenantId: string): Promise<ProductOptions> {
  const [{ data: cats }, { data: taxes }, { data: stations }] = await Promise.all([
    db.from("categories").select("id, name, parent_id").eq("tenant_id", tenantId).is("deleted_at", null).order("sort_order").order("name"),
    db.from("tax_settings").select("id, name, is_default").eq("tenant_id", tenantId).eq("is_active", true).order("rate_bps"),
    db.from("kitchen_stations").select("id, name, branches ( name )").eq("tenant_id", tenantId).eq("is_active", true).order("sort_order"),
  ]);
  return {
    categories: (cats ?? []).map((c) => ({ value: c.id, label: c.parent_id ? `↳ ${c.name}` : c.name })),
    taxes: (taxes ?? []).map((t) => ({ value: t.id, label: t.is_default ? `${t.name} (default)` : t.name })),
    stations: (stations ?? []).map((s) => {
      const branch = (s.branches as unknown as { name: string } | null)?.name;
      return { value: s.id, label: branch ? `${s.name} — ${branch}` : s.name };
    }),
  };
}

const FOOD = FOOD_TYPES.map((f) => ({ value: f, label: FOOD_TYPE_LABEL[f] }));

export function ProductForm({ action, options, product, disabled, defaultCategory, footer }: {
  action: FormAction; options: ProductOptions; product?: ProductRow; disabled?: boolean; defaultCategory?: string; footer?: React.ReactNode;
}) {
  return (
    <FormShell action={action} disabled={disabled} submitLabel={product ? "Save item" : "Create item"} className="grid gap-4 sm:grid-cols-2" footer={footer}>
      <TextField name="name" label="Name" defaultValue={product?.name} required className="sm:col-span-2" />
      <SelectField name="categoryId" label="Category" defaultValue={product?.category_id ?? defaultCategory} options={options.categories} />
      <MoneyField name="basePrice" label="Price" defaultMinor={product?.base_price_minor} required hint="Sizes, if any, have their own prices." />
      <SelectField name="foodType" label="Type" defaultValue={product?.food_type ?? "veg"} options={FOOD} />
      <SelectField name="taxSettingId" label="Tax rate" defaultValue={product?.tax_setting_id ?? ""} placeholder="Default rate" options={options.taxes} />
      <TextareaField name="description" label="Description" defaultValue={product?.description} className="sm:col-span-2" />
      <TextField name="tags" label="Tags" defaultValue={product?.tags.join(", ")} placeholder="bestseller, spicy" hint="Comma separated" />
      <TextField name="allergens" label="Allergens" defaultValue={product?.allergens.join(", ")} placeholder="gluten, dairy, nuts" hint="Comma separated; shown to customers" />
      <SelectField name="kitchenStationId" label="Kitchen station" defaultValue={product?.kitchen_station_id ?? ""} placeholder="Any station" options={options.stations} />
      <TextField name="prepTimeMinutes" label="Prep time (minutes)" defaultValue={product?.prep_time_minutes} inputMode="numeric" />
      <TextField name="sku" label="SKU / code" defaultValue={product?.sku} />
      <TextField name="sortOrder" label="Order in category" defaultValue={product?.sort_order ?? 0} inputMode="numeric" />
      <div className="flex flex-wrap gap-6 sm:col-span-2">
        <CheckboxField name="isAvailable" label="Available" defaultChecked={product?.is_available ?? true} />
        <CheckboxField name="isFeatured" label="Featured" defaultChecked={product?.is_featured} />
        <CheckboxField name="isSeasonal" label="Seasonal" defaultChecked={product?.is_seasonal} />
      </div>
    </FormShell>
  );
}
