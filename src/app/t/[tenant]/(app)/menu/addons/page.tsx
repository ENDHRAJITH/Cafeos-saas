import { Suspense } from "react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ActionButton } from "@/components/action-button";
import { CheckboxField, FormShell, MoneyField, SelectField, TextField } from "@/components/form-kit";
import { requireStaff } from "@/lib/auth/tenant";
import { FOOD_TYPES, FOOD_TYPE_LABEL } from "@/lib/validation/management";
import { removeAddon, saveAddon, saveAddonGroup } from "../actions";
import { MenuTabs } from "../menu-ui";

export default function AddonsPage({ params }: PageProps<"/t/[tenant]/menu/addons">) {
  return (
    <div className="max-w-5xl space-y-6">
      <PageHeader title="Menu" description="Add-on groups like “Choose your milk” or “Extra toppings”. Attach them to items on each item's page." />
      <Suspense fallback={<PageSkeleton />}><Addons params={params} /></Suspense>
    </div>
  );
}

type Group = {
  id: string; name: string; min_select: number; max_select: number; is_active: boolean;
  addons: { id: string; name: string; price_minor: number; food_type: string; is_available: boolean; sort_order: number }[];
};
const FOOD = FOOD_TYPES.map((f) => ({ value: f, label: FOOD_TYPE_LABEL[f] }));

async function Addons({ params }: { params: PageProps<"/t/[tenant]/menu/addons">["params"] }) {
  const { tenant: slug } = await params;
  const ctx = await requireStaff(slug, "menu.view");
  const { data } = await ctx.db.from("addon_groups")
    .select("id, name, min_select, max_select, is_active, addons ( id, name, price_minor, food_type, is_available, sort_order )")
    .eq("tenant_id", ctx.tenant.id).order("name").order("sort_order", { referencedTable: "addons" }).returns<Group[]>();
  const can = ctx.can("menu.manage");
  return (
    <div className="space-y-4">
      <MenuTabs slug={slug} active="addons" />
      {(data ?? []).map((g) => (
        <Card key={g.id}>
          <CardHeader>
            <CardTitle>{g.name}</CardTitle>
            <CardDescription>
              {g.min_select === 0 ? "Optional" : `Required: pick at least ${g.min_select}`} · up to {g.max_select}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <FormShell action={saveAddonGroup.bind(null, slug, g.id)} disabled={!can} inline>
              <TextField name="name" label="Group name" defaultValue={g.name} className="min-w-48 flex-1" />
              <TextField name="minSelect" label="Min" defaultValue={g.min_select} inputMode="numeric" className="w-20" />
              <TextField name="maxSelect" label="Max" defaultValue={g.max_select} inputMode="numeric" className="w-20" />
              <CheckboxField name="isActive" label="Active" defaultChecked={g.is_active} className="pb-2" />
            </FormShell>
            <div className="space-y-3 rounded-lg bg-ink-50/60 p-3">
              <p className="text-xs font-medium uppercase tracking-wide text-ink-500">Options</p>
              {g.addons.map((a) => (
                <FormShell key={a.id} action={saveAddon.bind(null, slug, g.id, a.id)} disabled={!can} inline
                  footer={<ActionButton size="sm" variant="ghost" action={removeAddon.bind(null, slug, a.id)} confirm={`Remove “${a.name}”?`}>Remove</ActionButton>}>
                  <TextField name="name" label="Option" defaultValue={a.name} className="min-w-40 flex-1" />
                  <MoneyField name="price" label="Extra price" defaultMinor={a.price_minor} className="w-32" />
                  <SelectField name="foodType" label="Type" defaultValue={a.food_type} options={FOOD} className="w-36" />
                  <TextField name="sortOrder" label="Order" defaultValue={a.sort_order} inputMode="numeric" className="w-20" />
                  <CheckboxField name="isAvailable" label="Available" defaultChecked={a.is_available} className="pb-2" />
                </FormShell>
              ))}
              {can && (
                <FormShell action={saveAddon.bind(null, slug, g.id, null)} submitLabel="Add option" inline>
                  <TextField name="name" label="New option" placeholder="Oat milk" className="min-w-40 flex-1" />
                  <MoneyField name="price" label="Extra price" defaultMinor={0} className="w-32" />
                  <SelectField name="foodType" label="Type" defaultValue="veg" options={FOOD} className="w-36" />
                  <input type="hidden" name="sortOrder" value={(g.addons.length + 1) * 10} />
                  <input type="hidden" name="isAvailable" value="on" />
                </FormShell>
              )}
            </div>
          </CardContent>
        </Card>
      ))}
      {can && (
        <Card>
          <CardHeader><CardTitle>New add-on group</CardTitle></CardHeader>
          <CardContent>
            <FormShell action={saveAddonGroup.bind(null, slug, null)} submitLabel="Add group" inline>
              <TextField name="name" label="Group name" placeholder="Choose your milk" className="min-w-48 flex-1" />
              <TextField name="minSelect" label="Min" defaultValue={0} inputMode="numeric" className="w-20" />
              <TextField name="maxSelect" label="Max" defaultValue={1} inputMode="numeric" className="w-20" />
              <input type="hidden" name="isActive" value="on" />
            </FormShell>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
