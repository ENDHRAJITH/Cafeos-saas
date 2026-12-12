/** Platform billing: labels, data-plane status and email content. Pure (unit tested). */
import { formatMoney } from "@/domain/money";

export type SubscriptionStatus = "trialing" | "active" | "past_due" | "grace" | "suspended" | "cancelled" | "expired";
export type InvoiceStatus = "draft" | "open" | "paid" | "void" | "uncollectible";

export const SUBSCRIPTION_LABEL: Record<SubscriptionStatus, string> = {
  trialing: "Free trial", active: "Active", past_due: "Payment overdue", grace: "Payment overdue",
  suspended: "Limited (unpaid)", cancelled: "Cancelled", expired: "Expired",
};
export const INVOICE_LABEL: Record<InvoiceStatus, string> = {
  draft: "Draft", open: "Due", paid: "Paid", void: "Void", uncollectible: "Uncollectible",
};
export const PAYMENT_METHODS = { bank_transfer: "Bank transfer", upi: "UPI", cash: "Cash", card: "Card", cheque: "Cheque", other: "Other" } as const;
export type PlatformPaymentMethod = keyof typeof PAYMENT_METHODS;

/**
 * What the tenant's data plane should be told. A limited (unpaid), cancelled or
 * expired subscription makes the business read-only: staff can still see and
 * export their data but cannot bill. An admin suspension wins over billing.
 */
export function dataPlaneStatusFor(tenantStatus: string, subscriptionStatus: SubscriptionStatus | null): "active" | "suspended" | "read_only" {
  if (tenantStatus === "suspended" || tenantStatus === "cancelled") return "suspended";
  if (subscriptionStatus === "suspended" || subscriptionStatus === "cancelled" || subscriptionStatus === "expired") return "read_only";
  return "active";
}

/** Monthly recurring revenue contribution of one subscription (annual / 12). */
export function monthlyValue(priceMinor: number, cycle: "monthly" | "annual"): number {
  return cycle === "annual" ? Math.round(priceMinor / 12) : priceMinor;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export type EmailKind = "invoice_issued" | "payment_received" | "payment_overdue" | "service_limited";
export type EmailContext = {
  businessName: string; ownerName: string; sellerName: string; billingUrl: string;
  invoice?: { number: string; totalMinor: number; currency: string; dueAt: string | null; periodStart: string | null; periodEnd: string | null; planName: string | null };
  paymentInstructions?: string | null; supportEmail?: string | null;
};

const day = (iso: string | null) => iso ? new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }).format(new Date(iso)) : "";

/** Subject + plain text + HTML for one email. Every value from the database is escaped in the HTML. */
export function renderBillingEmail(kind: EmailKind, c: EmailContext): { subject: string; text: string; html: string } {
  const inv = c.invoice;
  const amount = inv ? formatMoney(inv.totalMinor, inv.currency) : "";
  const lines: string[] = [];
  let subject: string;
  switch (kind) {
    case "invoice_issued":
      subject = `Invoice ${inv?.number} for ${c.businessName}: ${amount}`;
      lines.push(`Your ${c.sellerName} invoice ${inv?.number} for ${amount} is ready${inv?.planName ? ` (${inv.planName} plan, ${day(inv.periodStart)} – ${day(inv.periodEnd)})` : ""}.`,
        inv?.dueAt ? `Please pay by ${day(inv.dueAt)}.` : "");
      break;
    case "payment_received":
      subject = `Payment received: ${inv?.number}`;
      lines.push(`Thank you. We have recorded your payment of ${amount} for invoice ${inv?.number}.`);
      break;
    case "payment_overdue":
      subject = `Payment overdue: ${inv?.number} (${amount})`;
      lines.push(`Invoice ${inv?.number} for ${amount} was due on ${day(inv?.dueAt ?? null)} and is still unpaid.`,
        "Your service continues during the grace period. After it ends, your workspace becomes read-only until the invoice is paid.");
      break;
    case "service_limited":
      subject = `${c.businessName}: workspace is read-only until payment`;
      lines.push("Because an invoice is still unpaid after the grace period, your workspace is now read-only: you can see and export your data, but new orders and billing are paused.",
        "It is restored as soon as the payment is recorded.");
      break;
  }
  if (kind !== "payment_received" && c.paymentInstructions) lines.push(`How to pay: ${c.paymentInstructions}`);
  lines.push(`See your plan and invoices: ${c.billingUrl}`);
  if (c.supportEmail) lines.push(`Questions? ${c.supportEmail}`);
  const body = lines.filter(Boolean);
  const text = [`Hello ${c.ownerName},`, "", ...body, "", `— ${c.sellerName}`].join("\n");
  const html = `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5;color:#1c2420">`
    + `<p>Hello ${escapeHtml(c.ownerName)},</p>`
    + body.map((l) => `<p>${escapeHtml(l)}</p>`).join("")
    + `<p>— ${escapeHtml(c.sellerName)}</p></div>`;
  return { subject, text, html };
}
