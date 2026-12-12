/**
 * Permission keys. The database catalogue (public.permissions, seeded in
 * 20261210000800_seed_bootstrap_storage.sql) is authoritative and RLS enforces
 * it; this list types the UI. A unit test checks both lists are identical.
 */
export const PERMISSIONS = [
  "dashboard.view",
  "orders.view", "orders.create", "orders.update_status", "orders.cancel",
  "pos.use", "discounts.apply", "pos.close_day",
  "kitchen.view", "kitchen.update",
  "payments.view", "payments.record_manual", "payments.refund",
  "menu.view", "menu.manage",
  "tables.view", "tables.manage", "reservations.manage",
  "customers.view", "customers.manage", "feedback.view", "loyalty.manage",
  "inventory.view", "inventory.manage", "recipes.manage",
  "suppliers.view", "suppliers.manage", "purchases.view", "purchases.manage", "purchases.approve",
  "expenses.view", "expenses.manage",
  "reports.view", "reports.financial",
  "staff.view", "staff.manage",
  "branches.manage", "settings.manage", "integrations.manage",
  "notifications.view", "notifications.manage",
  "audit.view",
  "assistant.use",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export type StaffPermissions = { isOwner: boolean; granted: ReadonlySet<string> };

export function hasPermission(p: StaffPermissions, permission: Permission): boolean {
  return p.isOwner || p.granted.has(permission);
}

export const ROLE_KEYS = ["owner", "admin", "manager", "cashier", "kitchen", "inventory_manager", "delivery"] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];
