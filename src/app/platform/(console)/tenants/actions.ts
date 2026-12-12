"use server";

import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { assertPlatformRole } from "@/lib/auth/platform";
import { controlPlaneAdmin } from "@/lib/supabase/control-plane";
import { auditPlatform } from "@/lib/audit";
import { stepsFor } from "@/lib/provisioning/plan";
import { runProvisioningWorker } from "@/lib/provisioning/worker";
import { syncTenantToDataPlane } from "@/lib/tenancy/sync";
import { invalidateTenantCache } from "@/lib/tenancy/resolve";
import { fieldErrors, rejectSchema, suspendSchema, type FormState } from "@/lib/validation/tenant";
import type { InfrastructureModel } from "@/domain/plans/features";
import { dataPlaneStatusFor, type SubscriptionStatus } from "@/domain/billing/billing";

const ADMINS = ["super_admin", "platform_admin"] as const;
const id = z.uuid();

function kickWorker() {
  // Start provisioning right after the response is sent; cron picks up anything left.
  after(async () => {
    try {
      await runProvisioningWorker({ maxJobs: 1, budgetMs: 40_000 });
    } catch (err) {
      console.error(JSON.stringify({ level: "error", msg: "inline provisioning run failed", error: String(err) }));
    }
  });
}

export async function approveTenant(tenantId: string): Promise<FormState> {
  const user = await assertPlatformRole([...ADMINS]);
  if (!id.safeParse(tenantId).success) return { ok: false, message: "Invalid tenant" };
  const cp = controlPlaneAdmin();

  const { data: t } = await cp.from("tenants")
    .select("id, status, slug, subscription_plans:requested_plan_id ( infrastructure_model, is_active )")
    .eq("id", tenantId).single<{ id: string; status: string; slug: string; subscription_plans: { infrastructure_model: InfrastructureModel; is_active: boolean } | null }>();
  if (!t) return { ok: false, message: "Tenant not found" };
  if (t.status !== "pending_approval") return { ok: false, message: `Cannot approve a tenant that is ${t.status}` };
  if (!t.subscription_plans?.is_active) return { ok: false, message: "The requested plan is no longer active. Change the plan first." };

  const model = t.subscription_plans.infrastructure_model;
  // Guarded transition: only flips if still pending (protects against double clicks / two admins).
  const { data: updated } = await cp.from("tenants")
    .update({ status: "provisioning", reviewed_by: user.id, reviewed_at: new Date().toISOString() })
    .eq("id", tenantId).eq("status", "pending_approval").select("id");
  if (!updated?.length) return { ok: false, message: "This tenant was already reviewed." };

  const { error } = await cp.from("provisioning_jobs").insert({
    tenant_id: tenantId, kind: "provision", target_model: model, steps: stepsFor(model), created_by: user.id,
  });
  if (error) {
    await cp.from("tenants").update({ status: "pending_approval" }).eq("id", tenantId);
    return { ok: false, message: `Could not queue provisioning: ${error.message}` };
  }

  await auditPlatform({ actorId: user.id, actorType: "platform_user", action: "tenant.approve", targetType: "tenant", targetId: tenantId, tenantId, metadata: { model } });
  kickWorker();
  revalidatePath("/platform", "layout");
  return { ok: true, message: "Approved. Provisioning has started." };
}

export async function rejectTenant(_prev: FormState, fd: FormData): Promise<FormState> {
  const user = await assertPlatformRole([...ADMINS]);
  const parsed = rejectSchema.safeParse({ tenantId: fd.get("tenantId"), reason: fd.get("reason") });
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error) };
  const { data } = await controlPlaneAdmin().from("tenants")
    .update({ status: "rejected", rejection_reason: parsed.data.reason, reviewed_by: user.id, reviewed_at: new Date().toISOString() })
    .eq("id", parsed.data.tenantId).eq("status", "pending_approval").select("id");
  if (!data?.length) return { ok: false, message: "Only pending applications can be rejected." };
  await auditPlatform({ actorId: user.id, actorType: "platform_user", action: "tenant.reject", targetType: "tenant", targetId: parsed.data.tenantId, tenantId: parsed.data.tenantId, metadata: { reason: parsed.data.reason } });
  revalidatePath("/platform", "layout");
  return { ok: true, message: "Application rejected." };
}

export async function suspendTenant(_prev: FormState, fd: FormData): Promise<FormState> {
  const user = await assertPlatformRole([...ADMINS]);
  const parsed = suspendSchema.safeParse({ tenantId: fd.get("tenantId"), reason: fd.get("reason") });
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error) };
  const { data } = await controlPlaneAdmin().from("tenants")
    .update({ status: "suspended", suspended_reason: parsed.data.reason })
    .eq("id", parsed.data.tenantId).eq("status", "active").select("slug");
  if (!data?.length) return { ok: false, message: "Only active tenants can be suspended." };
  invalidateTenantCache(data[0].slug);
  let warning = "";
  try {
    await syncTenantToDataPlane(parsed.data.tenantId, "suspended");
  } catch (err) {
    warning = ` Data plane not updated yet (${String(err)}); staff are blocked by the control plane regardless.`;
  }
  await auditPlatform({ actorId: user.id, actorType: "platform_user", action: "tenant.suspend", targetType: "tenant", targetId: parsed.data.tenantId, tenantId: parsed.data.tenantId, metadata: { reason: parsed.data.reason } });
  revalidatePath("/platform", "layout");
  return { ok: true, message: `Tenant suspended.${warning}` };
}

export async function reactivateTenant(tenantId: string): Promise<FormState> {
  const user = await assertPlatformRole([...ADMINS]);
  if (!id.safeParse(tenantId).success) return { ok: false, message: "Invalid tenant" };
  const { data } = await controlPlaneAdmin().from("tenants")
    .update({ status: "active", suspended_reason: null }).eq("id", tenantId).eq("status", "suspended").select("slug");
  if (!data?.length) return { ok: false, message: "Only suspended tenants can be reactivated." };
  try {
    // Billing still applies: an unpaid (limited) subscription keeps the workspace read-only.
    const { data: sub } = await controlPlaneAdmin().from("tenant_subscriptions").select("status").eq("tenant_id", tenantId)
      .order("created_at", { ascending: false }).limit(1).maybeSingle<{ status: SubscriptionStatus }>();
    await syncTenantToDataPlane(tenantId, dataPlaneStatusFor("active", sub?.status ?? null));
  } catch (err) {
    await controlPlaneAdmin().from("tenants").update({ status: "suspended", suspended_reason: "reactivation failed: data plane unreachable" }).eq("id", tenantId);
    return { ok: false, message: `Could not reach the tenant's database: ${String(err)}` };
  }
  await auditPlatform({ actorId: user.id, actorType: "platform_user", action: "tenant.reactivate", targetType: "tenant", targetId: tenantId, tenantId });
  revalidatePath("/platform", "layout");
  return { ok: true, message: "Tenant reactivated." };
}

/** Starts a new job that resumes from the failed job's completed steps and saved state. */
export async function retryProvisioning(tenantId: string): Promise<FormState> {
  const user = await assertPlatformRole([...ADMINS]);
  if (!id.safeParse(tenantId).success) return { ok: false, message: "Invalid tenant" };
  const cp = controlPlaneAdmin();
  const { data: last } = await cp.from("provisioning_jobs").select("*").eq("tenant_id", tenantId)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!last || last.status !== "failed") return { ok: false, message: "There is no failed job to retry." };

  const { error } = await cp.from("provisioning_jobs").insert({
    tenant_id: tenantId, kind: last.kind, target_model: last.target_model, steps: last.steps,
    completed_steps: last.completed_steps, state: last.state, created_by: user.id,
  });
  if (error) return { ok: false, message: `Could not queue retry: ${error.message}` };
  await cp.from("tenants").update({ status: "provisioning" }).eq("id", tenantId).eq("status", "provisioning_failed");
  await auditPlatform({ actorId: user.id, actorType: "platform_user", action: "tenant.provisioning_retry", targetType: "tenant", targetId: tenantId, tenantId });
  kickWorker();
  revalidatePath("/platform", "layout");
  return { ok: true, message: "Retry queued." };
}

export async function runWorkerNow(): Promise<FormState> {
  const user = await assertPlatformRole(["super_admin"]);
  const result = await runProvisioningWorker({ maxJobs: 3, budgetMs: 40_000 });
  await auditPlatform({ actorId: user.id, actorType: "platform_user", action: "provisioning.run_now", metadata: { jobs: result.outcomes.length } });
  revalidatePath("/platform", "layout");
  return { ok: true, message: result.outcomes.length ? result.outcomes.map((o) => `${o.jobId.slice(0, 8)}: ${o.outcome.result}`).join(", ") : "No jobs were due." };
}
