import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { controlPlaneAdmin } from "@/lib/supabase/control-plane";
import { getSecret } from "@/lib/crypto/secret-store";
import { isValidSlug } from "@/domain/tenancy/host";
import { env, isDedicatedMode } from "@/lib/env";

/**
 * Server-side tenant resolution. The tenant is ALWAYS derived on the server
 * from the URL (slug / host) and the control plane — never from a tenant_id
 * supplied by the browser.
 */
export type TenantLifecycle =
  | "pending_approval" | "approved" | "provisioning" | "active"
  | "suspended" | "rejected" | "provisioning_failed" | "cancelled";

export type DataPlaneRef = {
  id: string;
  kind: "shared" | "dedicated";
  url: string;
  anonKey: string;
  serviceKeySecretId: string | null;
};

export type TenantContext = {
  id: string;
  slug: string;
  displayName: string;
  status: TenantLifecycle;
  model: "shared" | "dedicated_db" | "dedicated_deployment" | null;
  dataPlane: DataPlaneRef | null;
};

type Row = {
  id: string; slug: string; display_name: string; status: TenantLifecycle;
  tenant_infrastructure: {
    model: TenantContext["model"]; status: string;
    data_planes: { id: string; kind: "shared" | "dedicated"; api_url: string; anon_key: string; service_key_secret_id: string | null } | null;
  } | null;
};

const TTL_MS = 30_000;
const cache = new Map<string, { at: number; value: TenantContext | null }>();

function toContext(row: Row): TenantContext {
  const infra = row.tenant_infrastructure;
  const dp = infra?.data_planes ?? null;
  return {
    id: row.id,
    slug: row.slug,
    displayName: row.display_name,
    status: row.status,
    model: infra?.model ?? null,
    dataPlane: dp && infra?.status === "ready"
      ? { id: dp.id, kind: dp.kind, url: dp.api_url, anonKey: dp.anon_key, serviceKeySecretId: dp.service_key_secret_id }
      : null,
  };
}

const SELECT = `id, slug, display_name, status,
  tenant_infrastructure ( model, status, data_planes ( id, kind, api_url, anon_key, service_key_secret_id ) )`;

const DEDICATED_PLANE_ID = "dedicated-env";

/** Dedicated deployments know their single tenant from env and never call the control plane. */
function dedicatedTenant(): TenantContext {
  const e = env();
  return {
    id: e.DEDICATED_TENANT_ID!,
    slug: e.DEDICATED_TENANT_SLUG!,
    displayName: e.DEDICATED_TENANT_NAME!,
    status: "active",
    model: "dedicated_deployment",
    dataPlane: { id: DEDICATED_PLANE_ID, kind: "dedicated", url: e.DEDICATED_DATA_PLANE_URL!, anonKey: e.DEDICATED_DATA_PLANE_ANON_KEY!, serviceKeySecretId: null },
  };
}

export async function resolveTenantBySlug(slug: string): Promise<TenantContext | null> {
  if (!isValidSlug(slug)) return null;
  if (isDedicatedMode()) {
    const t = dedicatedTenant();
    return t.slug === slug ? t : null;
  }
  const key = `slug:${slug}`;
  const hit = cache.get(key);
  if (hit && performance.now() - hit.at < TTL_MS) return hit.value;

  const { data, error } = await controlPlaneAdmin()
    .from("tenants").select(SELECT).eq("slug", slug).is("deleted_at", null).maybeSingle<Row>();
  if (error) throw new Error(`tenant lookup failed: ${error.message}`);
  const value = data ? toContext(data) : null;
  cache.set(key, { at: performance.now(), value });
  return value;
}

export async function resolveTenantByHostname(hostname: string): Promise<TenantContext | null> {
  if (isDedicatedMode()) return dedicatedTenant(); // every host of a dedicated deployment is its tenant
  const key = `host:${hostname}`;
  const hit = cache.get(key);
  if (hit && performance.now() - hit.at < TTL_MS) return hit.value;

  const { data, error } = await controlPlaneAdmin()
    .from("tenant_domains").select("tenants ( slug )")
    .eq("hostname", hostname).eq("verification_status", "verified").maybeSingle<{ tenants: { slug: string } | null }>();
  if (error) throw new Error(`domain lookup failed: ${error.message}`);
  const value = data?.tenants ? await resolveTenantBySlug(data.tenants.slug) : null;
  cache.set(key, { at: performance.now(), value });
  return value;
}

export function invalidateTenantCache(slug?: string) {
  if (!slug) return cache.clear();
  cache.delete(`slug:${slug}`);
}

/** True when staff and customers may use the tenant's app. */
export function isTenantOperational(t: TenantContext): boolean {
  return t.status === "active" && t.dataPlane !== null;
}

// -----------------------------------------------------------------------------
// Data-plane service clients (bypass RLS). Server-only, after authorization.
// -----------------------------------------------------------------------------
const adminClients = new Map<string, SupabaseClient>();

export async function dataPlaneAdmin(dp: DataPlaneRef): Promise<SupabaseClient> {
  const existing = adminClients.get(dp.id);
  if (existing) return existing;
  if (dp.id === DEDICATED_PLANE_ID) {
    const client = createClient(dp.url, env().DEDICATED_DATA_PLANE_SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
    adminClients.set(dp.id, client);
    return client;
  }
  if (!dp.serviceKeySecretId) throw new Error(`data plane ${dp.id} has no service key configured`);
  const key = await getSecret(dp.serviceKeySecretId, "data_plane", dp.id, "service_role_key");
  const client = createClient(dp.url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  adminClients.set(dp.id, client);
  return client;
}

/** Every data plane that can hold tenant data, for background workers. */
export async function listWorkerDataPlanes(): Promise<DataPlaneRef[]> {
  if (isDedicatedMode()) {
    const dp = dedicatedTenant().dataPlane;
    return dp ? [dp] : [];
  }
  const { data, error } = await controlPlaneAdmin().from("data_planes")
    .select("id, kind, api_url, anon_key, service_key_secret_id").in("status", ["active", "draining"])
    .returns<{ id: string; kind: "shared" | "dedicated"; api_url: string; anon_key: string; service_key_secret_id: string | null }[]>();
  if (error) throw new Error(`data plane list failed: ${error.message}`);
  return (data ?? []).map((d) => ({ id: d.id, kind: d.kind, url: d.api_url, anonKey: d.anon_key, serviceKeySecretId: d.service_key_secret_id }));
}
