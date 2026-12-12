/**
 * Feature keys a subscription plan can switch on. Plans themselves (prices,
 * limits, which features) are data in the control plane, edited by the Super Admin.
 */
export const FEATURES = {
  qr_ordering: "QR ordering",
  pos: "POS billing",
  orders: "Order management",
  menu: "Digital menu",
  tables: "Table management",
  basic_reports: "Basic reports",
  kitchen_display: "Kitchen display",
  inventory: "Inventory",
  recipes: "Recipes & food cost",
  suppliers: "Suppliers & purchasing",
  expenses: "Expenses",
  crm: "Customer CRM",
  loyalty: "Loyalty & coupons",
  whatsapp: "WhatsApp notifications",
  advanced_reports: "Advanced analytics",
  staff_management: "Staff management",
  multi_branch: "Multi-branch",
  custom_domain: "Custom domain",
  advanced_permissions: "Custom roles & permissions",
  chatwoot: "Chatwoot inbox",
  n8n: "n8n automation",
  ai_assistant: "AI business assistant",
  priority_support: "Priority support",
} as const;

export type FeatureKey = keyof typeof FEATURES;
export const FEATURE_KEYS = Object.keys(FEATURES) as FeatureKey[];

export function isFeatureKey(v: string): v is FeatureKey {
  return Object.prototype.hasOwnProperty.call(FEATURES, v);
}

export const LIMIT_KEYS = ["branches", "staff", "products", "tables"] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];
/** null = unlimited */
export type PlanLimits = Partial<Record<LimitKey, number | null>>;

export type InfrastructureModel = "shared" | "dedicated_db" | "dedicated_deployment";

export const INFRASTRUCTURE_LABEL: Record<InfrastructureModel, string> = {
  shared: "Shared application + isolated tenant data",
  dedicated_db: "Shared application + dedicated database",
  dedicated_deployment: "Dedicated deployment + dedicated database",
};

/**
 * The plan feature a permission belongs to. Mirrors app.permission_feature in
 * the tenant database (which enforces it); kitchen and order permissions are
 * never gated so orders always flow. null = not gated.
 */
export function permissionFeature(permission: string): FeatureKey | null {
  if (permission.startsWith("pos.") || permission === "discounts.apply") return "pos";
  if (permission.startsWith("inventory.")) return "inventory";
  if (permission === "recipes.manage") return "recipes";
  if (permission.startsWith("suppliers.") || permission.startsWith("purchases.")) return "suppliers";
  if (permission.startsWith("expenses.")) return "expenses";
  if (permission.startsWith("customers.") || permission === "feedback.view") return "crm";
  if (permission === "loyalty.manage") return "loyalty";
  if (permission.startsWith("notifications.")) return "whatsapp";
  if (permission.startsWith("reports.")) return "basic_reports";
  if (permission === "assistant.use") return "ai_assistant";
  return null;
}
