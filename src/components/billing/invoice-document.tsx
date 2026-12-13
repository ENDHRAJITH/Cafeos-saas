import { InvoiceStatusBadge } from "@/components/status";
import { formatMoney } from "@/domain/money";
import { PAYMENT_METHODS, type PlatformPaymentMethod } from "@/domain/billing/billing";

export type InvoiceView = {
  number: string; status: string; subtotal_minor: number; tax_minor: number; total_minor: number; tax_bps: number; currency: string;
  period_start: string | null; period_end: string | null; due_at: string | null; paid_at: string | null; created_at: string;
  description: string | null; payment_method: string | null; payment_reference: string | null; void_reason: string | null;
};
export type SellerView = {
  seller_name: string; seller_address: string | null; seller_gstin: string | null; support_email: string | null;
  tax_label: string; payment_instructions: string | null;
};
export type BuyerView = { display_name: string; owner_name: string; owner_email: string; city: string | null };

const d = (iso: string | null) => iso ? new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }).format(new Date(iso)) : "—";

/** Printable platform invoice (subscription fee). Used by the platform console and the business's billing page. */
export function InvoiceDocument({ invoice: i, seller: s, buyer: b }: { invoice: InvoiceView; seller: SellerView; buyer: BuyerView }) {
  const m = (v: number) => formatMoney(Number(v), i.currency);
  return (
    <article className="theme-fixed space-y-6 rounded-xl border border-ink-100 bg-surface p-6 text-sm text-ink-900 print:border-0 print:p-0">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-lg font-semibold text-ink-900">{s.seller_name}</p>
          {s.seller_address && <p className="whitespace-pre-line text-ink-600">{s.seller_address}</p>}
          {s.seller_gstin && <p className="text-ink-600">GSTIN {s.seller_gstin}</p>}
          {s.support_email && <p className="text-ink-600">{s.support_email}</p>}
        </div>
        <div className="text-right">
          <p className="text-xs uppercase tracking-wide text-ink-500">{s.seller_gstin && i.tax_minor > 0 ? "Tax invoice" : "Invoice"}</p>
          <p className="text-lg font-semibold tabular-nums">{i.number}</p>
          <InvoiceStatusBadge status={i.status} />
        </div>
      </header>
      <div className="grid gap-4 sm:grid-cols-2">
        <div><p className="text-xs uppercase tracking-wide text-ink-500">Billed to</p>
          <p className="font-medium text-ink-900">{b.display_name}</p><p className="text-ink-600">{b.owner_name} · {b.owner_email}</p>{b.city && <p className="text-ink-600">{b.city}</p>}</div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 sm:text-right">
          <dt className="text-ink-500">Issued</dt><dd>{d(i.created_at)}</dd>
          <dt className="text-ink-500">Period</dt><dd>{d(i.period_start)} – {d(i.period_end)}</dd>
          <dt className="text-ink-500">Due</dt><dd>{d(i.due_at)}</dd>
          {i.paid_at && <><dt className="text-ink-500">Paid</dt><dd>{d(i.paid_at)}</dd></>}
        </dl>
      </div>
      <table className="w-full">
        <thead><tr className="border-b border-ink-100 text-left text-xs uppercase tracking-wide text-ink-500"><th className="py-2">Description</th><th className="py-2 text-right">Amount</th></tr></thead>
        <tbody>
          <tr className="border-b border-ink-100"><td className="py-2">{i.description ?? "Subscription"}</td><td className="py-2 text-right tabular-nums">{m(i.subtotal_minor)}</td></tr>
          {i.tax_minor > 0 && <tr><td className="py-1 text-ink-600">{s.tax_label} {(i.tax_bps / 100).toFixed(i.tax_bps % 100 ? 2 : 0)}%</td><td className="py-1 text-right tabular-nums">{m(i.tax_minor)}</td></tr>}
          <tr className="font-semibold"><td className="py-2">Total</td><td className="py-2 text-right tabular-nums">{m(i.total_minor)}</td></tr>
        </tbody>
      </table>
      {i.status === "paid" && (
        <p className="rounded-lg bg-brand-50 px-3 py-2 text-brand-800">
          Paid on {d(i.paid_at)}{i.payment_method ? ` by ${PAYMENT_METHODS[i.payment_method as PlatformPaymentMethod] ?? i.payment_method}` : ""}{i.payment_reference ? ` (ref. ${i.payment_reference})` : ""}.
        </p>
      )}
      {i.status === "void" && <p className="rounded-lg bg-ink-50 px-3 py-2 text-ink-700">Void: {i.void_reason}</p>}
      {i.status === "open" && s.payment_instructions && (
        <div className="rounded-lg bg-cream-100 px-3 py-2"><p className="font-medium text-ink-900">How to pay</p><p className="whitespace-pre-line text-ink-700">{s.payment_instructions}</p>
          <p className="mt-1 text-xs text-ink-500">Please mention {i.number} with your payment. It shows as paid once we have recorded it.</p></div>
      )}
    </article>
  );
}
