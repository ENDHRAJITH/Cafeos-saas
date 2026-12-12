import { SectionTabs } from "@/components/section-tabs";
import type { BadgeTone } from "@/components/ui/badge";

export const poTone = (s: string): BadgeTone =>
  s === "received" || s === "closed" ? "success" : s === "cancelled" ? "neutral" : s === "pending_approval" ? "warning" : "info";

export function PurchaseTabs({ slug, active }: { slug: string; active: "orders" | "suppliers" | "receive" }) {
  return (
    <SectionTabs label="Purchasing sections" active={active} tabs={[
      { key: "orders", href: `/t/${slug}/purchases`, label: "Purchase orders" },
      { key: "receive", href: `/t/${slug}/purchases/receive`, label: "Receive goods" },
      { key: "suppliers", href: `/t/${slug}/purchases/suppliers`, label: "Suppliers" },
    ]} />
  );
}
