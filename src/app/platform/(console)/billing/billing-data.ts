import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { BuyerView, InvoiceView, SellerView } from "@/components/billing/invoice-document";

export const INVOICE_COLUMNS = "id, tenant_id, number, status, subtotal_minor, tax_minor, total_minor, tax_bps, currency, period_start, period_end, due_at, paid_at, created_at, description, payment_method, payment_reference, void_reason";
export const SELLER_COLUMNS = "seller_name, seller_address, seller_gstin, support_email, tax_label, payment_instructions";

export async function loadInvoice(db: SupabaseClient, id: string, tenantId?: string) {
  let q = db.from("platform_invoices").select(`${INVOICE_COLUMNS}, tenants ( display_name, owner_name, owner_email, city )`).eq("id", id);
  if (tenantId) q = q.eq("tenant_id", tenantId);
  const [{ data: inv }, { data: seller }] = await Promise.all([
    q.maybeSingle<InvoiceView & { id: string; tenant_id: string; tenants: BuyerView | null }>(),
    db.from("platform_settings").select(SELLER_COLUMNS).maybeSingle<SellerView>(),
  ]);
  if (!inv || !inv.tenants || !seller) return null;
  return { invoice: inv, buyer: inv.tenants, seller };
}
