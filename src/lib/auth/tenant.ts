import "server-only";
import { notFound, redirect } from "next/navigation";
import type { SupabaseClient } from "@supabase/supabase-js";
import { dataPlaneSession } from "@/lib/supabase/data-plane";
import { isTenantOperational, resolveTenantBySlug, type TenantContext } from "@/lib/tenancy/resolve";
import { hasPermission, type Permission, type StaffPermissions } from "@/domain/rbac/permissions";
import { permissionFeature, type FeatureKey, type PlanLimits } from "@/domain/plans/features";
import { AuthorizationError } from "./platform";

export type StaffContext = {
  tenant: TenantContext;
  db: SupabaseClient;           // RLS-enforced client for this staff user
  userId: string;
  email: string | null;
  staffId: string;
  displayName: string;
  role: { key: string; name: string; isOwner: boolean };
  branchIds: string[] | null;
  permissions: StaffPermissions;
  /** Role grants it and the plan includes its feature. */
  can: (p: Permission) => boolean;
  /** The role grants it, whatever the plan (to explain "not in your plan"). */
  roleCan: (p: Permission) => boolean;
  /** Plan features and limits as mirrored into the tenant database. */
  plan: { code: string; features: string[]; limits: PlanLimits };
  hasFeature: (f: FeatureKey) => boolean;
};

type StaffRow = {
  id: string; display_name: string; branch_ids: string[] | null; status: string;
  roles: { key: string; name: string; is_owner: boolean; role_permissions: { permission_key: string }[] } | null;
};

export type TenantGate =
  | { kind: "ok"; ctx: StaffContext }
  | { kind: "not_found" }
  | { kind: "unavailable"; tenant: TenantContext }
  | { kind: "signed_out"; tenant: TenantContext }
  | { kind: "not_member"; tenant: TenantContext };

/**
 * Resolves tenant (server-side, from the slug) and the signed-in staff member.
 * Membership and permissions come from the tenant data plane through RLS, so a
 * user of Cafe A can never obtain a context for Cafe B.
 */
export async function loadStaffContext(slug: string): Promise<TenantGate> {
  const tenant = await resolveTenantBySlug(slug);
  if (!tenant) return { kind: "not_found" };
  if (!isTenantOperational(tenant) || !tenant.dataPlane) return { kind: "unavailable", tenant };

  const db = await dataPlaneSession(tenant.dataPlane);
  const { data: { user } } = await db.auth.getUser();
  if (!user) return { kind: "signed_out", tenant };

  const [{ data }, { data: mirror }] = await Promise.all([
    db.from("staff_profiles")
      .select("id, display_name, branch_ids, status, roles ( key, name, is_owner, role_permissions ( permission_key ) )")
      .eq("tenant_id", tenant.id).eq("user_id", user.id).eq("status", "active")
      .maybeSingle<StaffRow>(),
    db.from("tenants").select("plan_code, features, limits").eq("id", tenant.id)
      .maybeSingle<{ plan_code: string; features: string[]; limits: PlanLimits }>(),
  ]);
  if (!data?.roles || !mirror) return { kind: "not_member", tenant };

  const permissions: StaffPermissions = {
    isOwner: data.roles.is_owner,
    granted: new Set(data.roles.role_permissions.map((r) => r.permission_key)),
  };
  return {
    kind: "ok",
    ctx: {
      tenant, db, userId: user.id, email: user.email ?? null, staffId: data.id, displayName: data.display_name,
      role: { key: data.roles.key, name: data.roles.name, isOwner: data.roles.is_owner },
      branchIds: data.branch_ids, permissions,
      can: (p) => hasPermission(permissions, p) && planAllows(mirror.features, p),
      roleCan: (p) => hasPermission(permissions, p),
      plan: { code: mirror.plan_code, features: mirror.features, limits: mirror.limits ?? {} },
      hasFeature: (f) => mirror.features.includes(f),
    },
  };
}

function planAllows(features: string[], p: Permission): boolean {
  const f = permissionFeature(p);
  return f === null || features.includes(f);
}

/** Pages: redirect to the right place for every non-ok outcome. */
export async function requireStaff(slug: string, permission?: Permission): Promise<StaffContext> {
  const gate = await loadStaffContext(slug);
  switch (gate.kind) {
    case "not_found":
      notFound();
    case "unavailable":
      redirect(`/t/${slug}/unavailable`);
    case "signed_out":
      redirect(`/t/${slug}/login`);
    case "not_member":
      redirect(`/t/${slug}/login?error=not_member`);
    case "ok":
      if (permission && !gate.ctx.can(permission)) {
        if (gate.ctx.roleCan(permission)) redirect(`/t/${slug}?upgrade=${encodeURIComponent(permissionFeature(permission) ?? "")}`);
        redirect(`/t/${slug}?denied=${encodeURIComponent(permission)}`);
      }
      return gate.ctx;
  }
}

/** Server actions: throw instead of redirecting. */
export async function assertStaff(slug: string, permission: Permission): Promise<StaffContext> {
  const gate = await loadStaffContext(slug);
  if (gate.kind !== "ok") throw new AuthorizationError();
  if (!gate.ctx.can(permission)) {
    throw new AuthorizationError(gate.ctx.roleCan(permission)
      ? "This feature is not included in your plan."
      : "You don't have permission to do that.");
  }
  return gate.ctx;
}

/** Pages: the plan must include the feature (permissions are checked separately). */
export function requireFeature(ctx: StaffContext, slug: string, feature: FeatureKey): void {
  if (!ctx.hasFeature(feature)) redirect(`/t/${slug}?upgrade=${feature}`);
}
