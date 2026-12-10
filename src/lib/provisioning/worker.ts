import "server-only";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { controlPlaneAdmin } from "@/lib/supabase/control-plane";
import { env } from "@/lib/env";
import { invalidateTenantCache } from "@/lib/tenancy/resolve";
import { runJob, type Job, type JobPatch, type JobStore, type RunOutcome } from "./engine";
import type { StepName } from "./plan";
import { buildStepHandlers, type PlanRecord, type TenantRecord } from "./steps";
import { SupabaseManagementAdapter } from "./adapters/supabase-management";
import { VercelAdapter } from "./adapters/vercel";

type JobRow = {
  id: string; tenant_id: string; status: Job["status"]; steps: StepName[]; completed_steps: StepName[];
  state: Record<string, unknown>; attempts: number; max_attempts: number;
};

export function controlPlaneJobStore(cp: SupabaseClient): JobStore {
  return {
    async save(jobId: string, p: JobPatch) {
      const row: Record<string, unknown> = {};
      if (p.status) row.status = p.status;
      if (p.completedSteps) row.completed_steps = p.completedSteps;
      if (p.currentStep !== undefined) row.current_step = p.currentStep;
      if (p.state) row.state = p.state;
      if (p.attempts !== undefined) row.attempts = p.attempts;
      if (p.nextRunAt) row.next_run_at = p.nextRunAt.toISOString();
      if (p.lastError !== undefined) row.last_error = p.lastError;
      if (p.finished) row.finished_at = new Date().toISOString();
      if (p.releaseLease) { row.locked_by = null; row.locked_until = null; }
      const { error } = await cp.from("provisioning_jobs").update(row).eq("id", jobId);
      if (error) throw new Error(`failed to save job progress: ${error.message}`);
    },
    async log(jobId, level, step, message, data = {}) {
      await cp.from("provisioning_job_events").insert({ job_id: jobId, level, step, message, data });
    },
    async onFailed(job, error) {
      await cp.from("tenants").update({ status: "provisioning_failed" }).eq("id", job.tenantId);
      await cp.from("tenant_infrastructure").update({ status: "failed" }).eq("tenant_id", job.tenantId);
      await cp.from("platform_audit_logs").insert({
        actor_type: "system", action: "tenant.provisioning_failed", target_type: "provisioning_job",
        target_id: job.id, tenant_id: job.tenantId, metadata: { error },
      });
      invalidateTenantCache();
    },
  };
}

export function providersFromEnv() {
  const e = env();
  return {
    db: new SupabaseManagementAdapter({ token: e.SUPABASE_MANAGEMENT_TOKEN, orgId: e.SUPABASE_ORG_ID, dbPlan: e.SUPABASE_DB_PLAN }),
    deploy: new VercelAdapter({ token: e.VERCEL_TOKEN, teamId: e.VERCEL_TEAM_ID, gitRepo: e.VERCEL_GIT_REPO }),
  };
}

/**
 * Claims and runs due provisioning jobs until the time budget is spent.
 * Invoked by /api/cron/provisioning (Vercel Cron) and by the Super Admin
 * "run now" action.
 */
export async function runProvisioningWorker(opts: { budgetMs?: number; maxJobs?: number } = {}) {
  const cp = controlPlaneAdmin();
  const e = env();
  const workerId = `worker-${randomUUID().slice(0, 8)}`;
  const deadline = Date.now() + (opts.budgetMs ?? 45_000);
  const store = controlPlaneJobStore(cp);
  const providers = providersFromEnv();
  const outcomes: { jobId: string; outcome: RunOutcome }[] = [];

  for (let i = 0; i < (opts.maxJobs ?? 5) && Date.now() < deadline; i++) {
    const { data, error } = await cp.rpc("claim_provisioning_job", { p_worker: workerId, p_lease_seconds: 120 });
    if (error) throw new Error(`claim failed: ${error.message}`);
    const row = (data as JobRow[] | null)?.[0];
    if (!row) break;

    const job: Job = {
      id: row.id, tenantId: row.tenant_id, status: row.status, steps: row.steps, completedSteps: row.completed_steps,
      state: row.state ?? {}, attempts: row.attempts, maxAttempts: row.max_attempts,
    };

    const { data: tenant } = await cp.from("tenants")
      .select("id, slug, display_name, owner_name, owner_email, timezone, currency, country, requested_billing_cycle, requested_plan_id")
      .eq("id", job.tenantId).single<TenantRecord & { requested_plan_id: string }>();
    const { data: plan } = tenant
      ? await cp.from("subscription_plans")
          .select("id, code, features, limits, trial_days, currency, price_monthly_minor, price_annual_minor, infrastructure_model")
          .eq("id", tenant.requested_plan_id).single<PlanRecord>()
      : { data: null };

    if (!tenant || !plan) {
      await store.save(job.id, { status: "failed", lastError: "tenant or plan missing", finished: true, releaseLease: true });
      outcomes.push({ jobId: job.id, outcome: { result: "failed", step: job.steps[0], error: "tenant or plan missing" } });
      continue;
    }

    const handlers = buildStepHandlers({
      cp, ...providers, tenant, plan, appUrl: e.APP_URL, rootDomain: e.PLATFORM_ROOT_DOMAIN, region: e.SUPABASE_DEFAULT_REGION,
    });
    outcomes.push({ jobId: job.id, outcome: await runJob(job, handlers, store, { deadline }) });
  }
  return { workerId, outcomes };
}
