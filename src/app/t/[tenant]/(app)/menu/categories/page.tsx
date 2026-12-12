import { Suspense } from "react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ActionButton } from "@/components/action-button";
import { CheckboxField, FormShell, SelectField, TextField } from "@/components/form-kit";
import { requireStaff } from "@/lib/auth/tenant";
import { ImageUpload } from "@/components/image-upload";
import { menuImageUrl } from "@/lib/media";
import { archiveCategory, removeCategoryImage, saveCategory, uploadCategoryImage } from "../actions";
import { MenuTabs } from "../menu-ui";

export default function CategoriesPage({ params }: PageProps<"/t/[tenant]/menu/categories">) {
  return (
    <div className="max-w-5xl space-y-6">
      <PageHeader title="Menu" description="Categories organise your menu. Hidden categories are not shown to customers." />
      <Suspense fallback={<PageSkeleton />}><Categories params={params} /></Suspense>
    </div>
  );
}

type Cat = { id: string; name: string; description: string | null; parent_id: string | null; sort_order: number; is_active: boolean; image_path: string | null; products: { count: number }[] };

async function Categories({ params }: { params: PageProps<"/t/[tenant]/menu/categories">["params"] }) {
  const { tenant: slug } = await params;
  const ctx = await requireStaff(slug, "menu.view");
  const { data } = await ctx.db.from("categories")
    .select("id, name, description, parent_id, sort_order, is_active, image_path, products ( count )")
    .eq("tenant_id", ctx.tenant.id).is("deleted_at", null).is("products.deleted_at", null)
    .order("sort_order").order("name").returns<Cat[]>();
  const cats = data ?? [];
  const can = ctx.can("menu.manage");
  // Top-level categories first, each followed by its children.
  const ordered = cats.filter((c) => !c.parent_id).flatMap((p) => [p, ...cats.filter((c) => c.parent_id === p.id)]);
  const parents = (self?: string) => cats.filter((c) => !c.parent_id && c.id !== self).map((c) => ({ value: c.id, label: c.name }));

  return (
    <div className="space-y-4">
      <MenuTabs slug={slug} active="categories" />
      {ordered.map((c) => (
        <Card key={c.id} className={c.parent_id ? "ml-6" : undefined}>
          <CardContent className="pt-5">
            <FormShell action={saveCategory.bind(null, slug, c.id)} disabled={!can} className="grid gap-4 sm:grid-cols-[1fr_1fr_100px]"
              footer={can && (
                <>
                  <span className="text-xs text-ink-500">{c.products[0]?.count ?? 0} items</span>
                  <ActionButton size="sm" variant="ghost" action={archiveCategory.bind(null, slug, c.id)} confirm={`Archive “${c.name}”?`}>Archive</ActionButton>
                </>
              )}>
              <TextField name="name" label="Name" defaultValue={c.name} />
              <SelectField name="parentId" label="Inside" defaultValue={c.parent_id ?? ""} placeholder="— Top level —" options={parents(c.id)} />
              <TextField name="sortOrder" label="Order" defaultValue={c.sort_order} inputMode="numeric" />
              <TextField name="description" label="Description" defaultValue={c.description} className="sm:col-span-2" />
              <CheckboxField name="isActive" label="Visible to customers" defaultChecked={c.is_active} className="self-end pb-2" />
            </FormShell>
            <div className="mt-4 flex flex-wrap items-end gap-3 border-t border-ink-100 pt-4">
              <ImageUpload action={uploadCategoryImage.bind(null, slug, c.id)} currentUrl={menuImageUrl(ctx.tenant.dataPlane!.url, c.image_path, "banner")}
                disabled={!can} wide label="Upload picture" hint="Shown as the section banner on the customer menu. Wide photos (3:1) look best." />
              {can && c.image_path && <ActionButton size="sm" variant="ghost" action={removeCategoryImage.bind(null, slug, c.id)}>Remove picture</ActionButton>}
            </div>
          </CardContent>
        </Card>
      ))}
      {can && (
        <Card>
          <CardHeader><CardTitle>New category</CardTitle></CardHeader>
          <CardContent>
            <FormShell action={saveCategory.bind(null, slug, null)} submitLabel="Add category" className="grid gap-4 sm:grid-cols-[1fr_1fr_100px]">
              <TextField name="name" label="Name" placeholder="Hot coffee" />
              <SelectField name="parentId" label="Inside" placeholder="— Top level —" options={parents()} />
              <TextField name="sortOrder" label="Order" defaultValue={(ordered.length + 1) * 10} inputMode="numeric" />
              <TextField name="description" label="Description" className="sm:col-span-2" />
              <CheckboxField name="isActive" label="Visible to customers" defaultChecked className="self-end pb-2" />
            </FormShell>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
