import { Suspense } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent } from "@/components/ui/card";
import { requireStaff } from "@/lib/auth/tenant";
import { saveProduct } from "../../actions";
import { loadProductOptions, ProductForm } from "../product-form";

export default function NewProductPage({ params, searchParams }: PageProps<"/t/[tenant]/menu/products/new">) {
  return <Suspense fallback={<PageSkeleton />}><NewProduct params={params} searchParams={searchParams} /></Suspense>;
}

async function NewProduct({ params, searchParams }: Pick<PageProps<"/t/[tenant]/menu/products/new">, "params" | "searchParams">) {
  const { tenant: slug } = await params;
  const { c } = await searchParams;
  const ctx = await requireStaff(slug, "menu.manage");
  const options = await loadProductOptions(ctx.db, ctx.tenant.id);
  return (
    <div className="max-w-3xl space-y-6">
      <Link href={`/t/${slug}/menu`} className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-ink-800"><ArrowLeft className="size-4" />Menu</Link>
      <PageHeader title="New item" description="You can add a photo, sizes and add-ons after creating it." />
      <Card><CardContent className="pt-6">
        <ProductForm action={saveProduct.bind(null, slug, null)} options={options} defaultCategory={typeof c === "string" ? c : undefined} />
      </CardContent></Card>
    </div>
  );
}
