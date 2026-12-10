import "server-only";
import { controlPlaneAdmin } from "@/lib/supabase/control-plane";
import { dataPlaneAdmin, invalidateTenantCache, resolveTenantBySlug } from "./resolve";

/**
 * Pushes the control-plane view of a tenant (status + plan features/limits)
 * into its data plane, where RLS enforces it (suspended tenants lose access).
 */
export async function syncTenantToDataPlane(tenantId: string, dataPlaneStatus: "active" | "suspended" | "read_only" | "closed") {
  const cp = controlPlaneAdmin();
  const { data: t } = await cp.from("tenants").select("slug").eq("id", tenantId).single();
  if (!t) throw new Error("tenant not found");
  invalidateTenantCache(t.slug);

  const { data: sub } = await cp.from("tenant_subscriptions")
    .select("subscription_plans ( code, features, limits )")
    .eq("tenant_id", tenantId).in("status", ["trialing", "active", "past_due", "grace"]).maybeSingle<{
      subscription_plans: { code: string; features: string[]; limits: Record<string, unknown> } | null;
    }>();

  // Resolve the data plane even if the tenant is currently not "active" in the control plane.
  const { data: infra } = await cp.from("tenant_infrastructure")
    .select("status, data_planes ( id, kind, api_url, anon_key, service_key_secret_id )").eq("tenant_id", tenantId)
    .maybeSingle<{ status: string; data_planes: { id: string; kind: "shared" | "dedicated"; api_url: string; anon_key: string; service_key_secret_id: string | null } | null }>();
  if (!infra?.data_planes) return { synced: false, reason: "no data plane yet" };

  const dp = await dataPlaneAdmin({
    id: infra.data_planes.id, kind: infra.data_planes.kind, url: infra.data_planes.api_url,
    anonKey: infra.data_planes.anon_key, serviceKeySecretId: infra.data_planes.service_key_secret_id,
  });
  const plan = sub?.subscription_plans;
  const { error } = await dp.rpc("sync_tenant_state", {
    p_tenant_id: tenantId, p_status: dataPlaneStatus,
    p_plan_code: plan?.code ?? "none", p_features: plan?.features ?? [], p_limits: plan?.limits ?? {},
  });
  if (error) throw new Error(`data plane sync failed: ${error.message}`);
  await resolveTenantBySlug(t.slug); // warm cache
  return { synced: true };
}
