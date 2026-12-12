import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { ActionButton } from "@/components/action-button";
import { CheckboxField, CheckboxGroupField, FormShell, MoneyField, SelectField, TextField } from "@/components/form-kit";
import { formatMoney } from "@/domain/money";
import { requireStaff } from "@/lib/auth/tenant";
import { menuImageUrl } from "@/lib/media";
import { WEEKDAYS } from "@/lib/validation/management";
import {
  addAvailability, archiveProduct, removeAvailability, removeProductImage, removeVariant, saveBranchOverride, saveProduct,
  saveVariant, setProductAddonGroups, uploadProductImage,
} from "../../actions";
import { FoodTypeMark } from "../../menu-ui";
import { loadProductOptions, ProductForm, type ProductRow } from "../product-form";
import { ImageUpload } from "@/components/image-upload";

export default function ProductPage({ params, searchParams }: PageProps<"/t/[tenant]/menu/products/[id]">) {
  return <Suspense fallback={<PageSkeleton />}><Product params={params} searchParams={searchParams} /></Suspense>;
}

type Variant = { id: string; name: string; price_minor: number; is_default: boolean; is_active: boolean; sort_order: number };
type Group = { id: string; name: string; min_select: number; max_select: number; is_active: boolean };
type Override = { branch_id: string; price_override_minor: number | null; is_listed: boolean; is_available: boolean };
type Window = { id: string; branch_id: string | null; weekdays: number[]; start_time: string | null; end_time: string | null; start_date: string | null; end_date: string | null };

async function Product({ params, searchParams }: Pick<PageProps<"/t/[tenant]/menu/products/[id]">, "params" | "searchParams">) {
  const { tenant: slug, id } = await params;
  const { created } = await searchParams;
  const ctx = await requireStaff(slug, "menu.view");
  const t = ctx.tenant.id;
  const [{ data: p }, options, { data: variants }, { data: groups }, { data: attached }, { data: branches }, { data: overrides }, { data: windows }] = await Promise.all([
    ctx.db.from("products").select("*").eq("tenant_id", t).eq("id", id).is("deleted_at", null).maybeSingle<ProductRow>(),
    loadProductOptions(ctx.db, t),
    ctx.db.from("product_variants").select("id, name, price_minor, is_default, is_active, sort_order").eq("tenant_id", t).eq("product_id", id).order("sort_order").returns<Variant[]>(),
    ctx.db.from("addon_groups").select("id, name, min_select, max_select, is_active").eq("tenant_id", t).order("name").returns<Group[]>(),
    ctx.db.from("product_addons").select("addon_group_id").eq("tenant_id", t).eq("product_id", id).order("sort_order"),
    ctx.db.from("branches").select("id, name").eq("tenant_id", t).is("deleted_at", null).order("created_at"),
    ctx.db.from("product_branch_overrides").select("branch_id, price_override_minor, is_listed, is_available").eq("tenant_id", t).eq("product_id", id).returns<Override[]>(),
    ctx.db.from("product_availability").select("id, branch_id, weekdays, start_time, end_time, start_date, end_date").eq("tenant_id", t).eq("product_id", id).order("created_at").returns<Window[]>(),
  ]);
  if (!p) notFound();
  const can = ctx.can("menu.manage");
  const branchName = new Map((branches ?? []).map((b) => [b.id as string, b.name as string]));
  const overrideFor = new Map((overrides ?? []).map((o) => [o.branch_id, o]));

  return (
    <div className="max-w-4xl space-y-6">
      <Link href={`/t/${slug}/menu`} className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-ink-800"><ArrowLeft className="size-4" />Menu</Link>
      <PageHeader
        title={p.name}
        eyebrow={<span className="inline-flex items-center gap-2"><FoodTypeMark type={p.food_type} />{formatMoney(p.base_price_minor)}</span>}
        actions={p.is_available ? <Badge tone="success">Available</Badge> : <Badge tone="warning">Sold out</Badge>}
      />
      {created === "1" && <Alert tone="success">Item created. Add a photo, sizes or add-ons below.</Alert>}

      <Card>
        <CardHeader><CardTitle>Details</CardTitle></CardHeader>
        <CardContent>
          <ProductForm action={saveProduct.bind(null, slug, p.id)} options={options} product={p} disabled={!can}
            footer={<ActionButton variant="ghost" action={archiveProduct.bind(null, slug, p.id)} confirm={`Remove “${p.name}” from the menu? Past orders keep their records.`}>Remove item</ActionButton>} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Photo</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <ImageUpload action={uploadProductImage.bind(null, slug, p.id)} currentUrl={menuImageUrl(ctx.tenant.dataPlane!.url, p.image_path)} disabled={!can} />
          {can && p.image_path && <ActionButton size="sm" variant="ghost" action={removeProductImage.bind(null, slug, p.id)}>Remove photo</ActionButton>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Sizes</CardTitle>
          <CardDescription>Optional. Each size has its own full price, e.g. Regular ₹150 and Large ₹190. Customers must choose one.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {(variants ?? []).map((v) => (
            <FormShell key={v.id} action={saveVariant.bind(null, slug, p.id, v.id)} disabled={!can} inline submitLabel="Save"
              footer={<ActionButton size="sm" variant="ghost" action={removeVariant.bind(null, slug, v.id)} confirm={`Remove size “${v.name}”?`}>Remove</ActionButton>}>
              <TextField name="name" label="Size" defaultValue={v.name} className="min-w-36 flex-1" />
              <MoneyField name="price" label="Price" defaultMinor={v.price_minor} className="w-32" />
              <TextField name="sortOrder" label="Order" defaultValue={v.sort_order} inputMode="numeric" className="w-20" />
              <CheckboxField name="isDefault" label="Default" defaultChecked={v.is_default} className="pb-2" />
              <CheckboxField name="isActive" label="Active" defaultChecked={v.is_active} className="pb-2" />
            </FormShell>
          ))}
          {can && (
            <FormShell action={saveVariant.bind(null, slug, p.id, null)} inline submitLabel="Add size">
              <TextField name="name" label="New size" placeholder="Large" className="min-w-36 flex-1" />
              <MoneyField name="price" label="Price" className="w-32" />
              <input type="hidden" name="sortOrder" value={((variants?.length ?? 0) + 1) * 10} />
              <input type="hidden" name="isActive" value="on" />
              <CheckboxField name="isDefault" label="Default" defaultChecked={(variants?.length ?? 0) === 0} className="pb-2" />
            </FormShell>
          )}
          {!can && (variants ?? []).length === 0 && <p className="text-sm text-ink-500">No sizes.</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Add-ons</CardTitle>
          <CardDescription>Manage groups and their options under <Link className="underline" href={`/t/${slug}/menu/addons`}>Menu → Add-ons</Link>.</CardDescription>
        </CardHeader>
        <CardContent>
          {(groups ?? []).length === 0 ? (
            <p className="text-sm text-ink-500">No add-on groups yet.</p>
          ) : (
            <FormShell action={setProductAddonGroups.bind(null, slug, p.id)} disabled={!can} submitLabel="Save add-ons">
              <CheckboxGroupField name="addonGroupIds" label="Offer these with this item"
                defaultValues={(attached ?? []).map((a) => a.addon_group_id as string)}
                options={(groups ?? []).map((g) => ({
                  value: g.id, label: g.is_active ? g.name : `${g.name} (inactive)`,
                  hint: g.min_select > 0 ? `Required, ${g.min_select}–${g.max_select}` : `Optional, up to ${g.max_select}`,
                }))} />
            </FormShell>
          )}
        </CardContent>
      </Card>

      {(branches ?? []).length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Per-branch settings</CardTitle>
            <CardDescription>Change the price or hide this item at a specific branch. Leave the price empty to use {formatMoney(p.base_price_minor)}. Sizes move up or down by the same amount.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {(branches ?? []).map((b) => {
              const o = overrideFor.get(b.id as string);
              return (
                <FormShell key={b.id as string} action={saveBranchOverride.bind(null, slug, p.id)} disabled={!can} inline submitLabel="Save">
                  <input type="hidden" name="branchId" value={b.id as string} />
                  <p className="w-40 pb-2 text-sm font-medium">{b.name as string}</p>
                  <MoneyField name="priceOverride" label="Price here" defaultMinor={o?.price_override_minor ?? null} placeholder="Standard" className="w-36" />
                  <CheckboxField name="isListed" label="On the menu" defaultChecked={o?.is_listed ?? true} className="pb-2" />
                  <CheckboxField name="isAvailable" label="In stock" defaultChecked={o?.is_available ?? true} className="pb-2" />
                </FormShell>
              );
            })}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Schedule</CardTitle>
          <CardDescription>Limit when this item can be ordered, e.g. breakfast 07:00–11:00 on weekdays. With no schedule, it&apos;s available whenever the branch is open.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {(windows ?? []).map((w) => (
            <div key={w.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-ink-100 px-3 py-2 text-sm">
              <span className="font-medium">{w.weekdays.length === 7 ? "Every day" : w.weekdays.map((d) => WEEKDAYS[d].slice(0, 3)).join(", ")}</span>
              <span>{w.start_time ? `${w.start_time.slice(0, 5)}–${w.end_time!.slice(0, 5)}` : "All day"}</span>
              {(w.start_date || w.end_date) && <span className="text-ink-500">{w.start_date ?? "…"} to {w.end_date ?? "…"}</span>}
              <span className="text-ink-500">{w.branch_id ? branchName.get(w.branch_id) ?? "Branch" : "All branches"}</span>
              {can && <span className="ml-auto"><ActionButton size="sm" variant="ghost" action={removeAvailability.bind(null, slug, w.id)}>Remove</ActionButton></span>}
            </div>
          ))}
          {can && (
            <FormShell action={addAvailability.bind(null, slug, p.id)} submitLabel="Add schedule" className="grid gap-4 sm:grid-cols-4">
              <CheckboxGroupField name="weekdays" label="Days" className="sm:col-span-4"
                defaultValues={["0", "1", "2", "3", "4", "5", "6"]} options={WEEKDAYS.map((d, i) => ({ value: String(i), label: d }))} />
              <TextField name="startTime" label="From" type="time" />
              <TextField name="endTime" label="To" type="time" />
              <TextField name="startDate" label="Starting" type="date" />
              <TextField name="endDate" label="Until" type="date" />
              <SelectField name="branchId" label="Branch" placeholder="All branches" className="sm:col-span-2"
                options={(branches ?? []).map((b) => ({ value: b.id as string, label: b.name as string }))} />
            </FormShell>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
