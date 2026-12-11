import "server-only";
import type { StaffContext } from "@/lib/auth/tenant";
import type { BadgeTone } from "@/components/ui/badge";

export type RoleRow = { id: string; key: string; name: string; description: string | null; is_owner: boolean; is_system: boolean; role_permissions: { permission_key: string }[] };

/** Roles with their permissions, plus which of them the current user may assign (mirrors app.can_assign_role). */
export async function loadRoles(ctx: StaffContext) {
  const { data } = await ctx.db.from("roles").select("id, key, name, description, is_owner, is_system, role_permissions ( permission_key )")
    .eq("tenant_id", ctx.tenant.id).order("is_system", { ascending: false }).order("name").returns<RoleRow[]>();
  const roles = data ?? [];
  const assignable = roles.filter((r) => ctx.role.isOwner
    || (!r.is_owner && r.role_permissions.every((p) => ctx.permissions.granted.has(p.permission_key))));
  return { roles, assignable };
}

export async function loadBranches(ctx: StaffContext) {
  const { data } = await ctx.db.from("branches").select("id, name").eq("tenant_id", ctx.tenant.id).is("deleted_at", null).order("created_at");
  return (data ?? []) as { id: string; name: string }[];
}

export const STAFF_STATUS: Record<string, { tone: BadgeTone; label: string }> = {
  active: { tone: "success", label: "Active" }, invited: { tone: "info", label: "Invited" },
  suspended: { tone: "warning", label: "Suspended" }, removed: { tone: "neutral", label: "Removed" },
};
