"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { createClient } from "@supabase/supabase-js";
import { assertPlatformRole } from "@/lib/auth/platform";
import { controlPlaneAdmin } from "@/lib/supabase/control-plane";
import { putSecret } from "@/lib/crypto/secret-store";
import { auditPlatform } from "@/lib/audit";
import { dataPlaneSchema, fieldErrors, formToObject, type FormState } from "@/lib/validation/tenant";

/**
 * Registers a shared tenant pool (an existing Supabase project with the tenant
 * migrations applied). The service key is verified, then stored encrypted.
 */
export async function registerSharedDataPlane(_prev: FormState, fd: FormData): Promise<FormState> {
  const user = await assertPlatformRole(["super_admin"]);
  const raw = formToObject(fd);
  const parsed = dataPlaneSchema.safeParse(raw);
  const safeValues = { ...raw, serviceRoleKey: "", anonKey: "" };
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: safeValues };
  const v = parsed.data;

  // Verify: the key works and the tenant schema is installed.
  const probe = createClient(v.apiUrl, v.serviceRoleKey, { auth: { persistSession: false } });
  const { error: probeErr } = await probe.from("tenants").select("id", { head: true, count: "exact" });
  if (probeErr) {
    return { ok: false, message: `Could not verify the project: ${probeErr.message}. Is the tenant schema migrated?`, values: safeValues };
  }
  const { error: fnErr } = await probe.rpc("find_auth_user_id", { p_email: "probe@invalid.local" });
  if (fnErr) return { ok: false, message: `Tenant schema looks out of date (${fnErr.message}). Run the tenant migrations first.`, values: safeValues };

  const id = randomUUID();
  const secretId = await putSecret("data_plane", id, "service_role_key", v.serviceRoleKey);
  const ref = /^https:\/\/([a-z0-9]+)\.supabase\.co/.exec(v.apiUrl)?.[1] ?? null;
  const { error } = await controlPlaneAdmin().from("data_planes").insert({
    id, name: v.name, kind: "shared", project_ref: ref, api_url: v.apiUrl, anon_key: v.anonKey,
    service_key_secret_id: secretId, region: v.region || null, status: "active", max_tenants: v.maxTenants,
  });
  if (error) return { ok: false, message: error.code === "23505" ? "A data plane with this name or project already exists." : error.message, values: safeValues };

  await auditPlatform({ actorId: user.id, actorType: "platform_user", action: "data_plane.register", targetType: "data_plane", targetId: id, metadata: { name: v.name, url: v.apiUrl } });
  revalidatePath("/platform/infrastructure");
  return { ok: true, message: `${v.name} registered and verified.` };
}

export async function setDataPlaneStatus(id: string, status: "active" | "draining"): Promise<FormState> {
  const user = await assertPlatformRole(["super_admin"]);
  const { data } = await controlPlaneAdmin().from("data_planes").update({ status }).eq("id", id).eq("kind", "shared").select("id");
  if (!data?.length) return { ok: false, message: "Data plane not found" };
  await auditPlatform({ actorId: user.id, actorType: "platform_user", action: `data_plane.${status}`, targetType: "data_plane", targetId: id });
  revalidatePath("/platform/infrastructure");
  return { ok: true, message: status === "draining" ? "No new tenants will be placed here." : "Accepting new tenants." };
}
