import { NextResponse, type NextRequest } from "next/server";
import { loadStaffContext } from "@/lib/auth/tenant";
import { qrSvg, qrUrl } from "@/lib/qr";

/** SVG download of an active QR code. Staff only (tables.view); RLS scopes the lookup. */
export async function GET(req: NextRequest, ctx: RouteContext<"/t/[tenant]/qr/[id]">) {
  const { tenant: slug, id } = await ctx.params;
  const gate = await loadStaffContext(slug);
  if (gate.kind !== "ok" || !gate.ctx.can("tables.view")) return new NextResponse("Not found", { status: 404 });
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new NextResponse("Not found", { status: 404 });
  const { data: qr } = await gate.ctx.db.from("qr_codes").select("token, kind, restaurant_tables ( label )")
    .eq("tenant_id", gate.ctx.tenant.id).eq("id", id).eq("is_active", true)
    .maybeSingle<{ token: string; kind: string; restaurant_tables: { label: string } | null }>();
  if (!qr) return new NextResponse("Not found", { status: 404 });
  const svg = await qrSvg(qrUrl(slug, qr.token));
  const name = `${slug}-${(qr.restaurant_tables?.label ?? qr.kind).replace(/[^A-Za-z0-9-]+/g, "-")}.svg`;
  return new NextResponse(svg, {
    headers: {
      "content-type": "image/svg+xml; charset=utf-8",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      ...(req.nextUrl.searchParams.get("download") ? { "content-disposition": `attachment; filename="${name}"` } : {}),
    },
  });
}
