import "server-only";
import { randomBytes, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSecret, putSecret } from "@/lib/crypto/secret-store";
import { dataPlaneAdmin, invalidateTenantCache, type DataPlaneRef } from "@/lib/tenancy/resolve";
import type { InfrastructureModel } from "@/domain/plans/features";
import { PermanentError, RetryableError, WaitError } from "./errors";
import { STEP, type StepName } from "./plan";
import type { StepHandler } from "./engine";
import type { DatabaseProvider, DeploymentProvider } from "./adapters/types";
import { applyTenantMigrations, loadTenantMigrations } from "./migrations";

export type TenantRecord = {
  id: string; slug: string; display_name: string; owner_name: string; owner_email: string;
  timezone: string; currency: string; country: string; requested_billing_cycle: "monthly" | "annual";
};
export type PlanRecord = {
  id: string; code: string; features: string[]; limits: Record<string, number | null>;
  trial_days: number; currency: string; price_monthly_minor: number | null; price_annual_minor: number | null;
  infrastructure_model: InfrastructureModel;
};

export type StepDeps = {
  cp: SupabaseClient;
  db: DatabaseProvider;
  deploy: DeploymentProvider;
  tenant: TenantRecord;
  plan: PlanRecord;
  appUrl: string;
  rootDomain: string;
  region: string;
};

async function must<T>(p: PromiseLike<{ data: T; error: { message: string } | null }>, what: string): Promise<NonNullable<T>> {
  const { data, error } = await p;
  if (error) throw new RetryableError(`${what}: ${error.message}`);
  if (data === null || data === undefined) throw new RetryableError(`${what}: no data returned`);
  return data as NonNullable<T>;
}

async function exec(p: PromiseLike<{ error: { message: string } | null }>, what: string): Promise<void> {
  const { error } = await p;
  if (error) throw new RetryableError(`${what}: ${error.message}`);
}

async function loadDataPlane(cp: SupabaseClient, id: string): Promise<DataPlaneRef> {
  const row = await must(
    cp.from("data_planes").select("id, kind, api_url, anon_key, service_key_secret_id").eq("id", id).single<{
      id: string; kind: "shared" | "dedicated"; api_url: string; anon_key: string; service_key_secret_id: string | null;
    }>(),
    "load data plane",
  );
  return { id: row.id, kind: row.kind, url: row.api_url, anonKey: row.anon_key, serviceKeySecretId: row.service_key_secret_id };
}

export function buildStepHandlers(d: StepDeps): Partial<Record<StepName, StepHandler>> {
  const projectName = `cafeos-${d.tenant.slug}`;
  const model = d.plan.infrastructure_model;

  return {
    [STEP.allocateSharedDataPlane]: async () => {
      const planes = await must(
        d.cp.from("data_planes").select("id, max_tenants, tenant_infrastructure(count)")
          .eq("kind", "shared").eq("status", "active").order("created_at")
          .returns<{ id: string; max_tenants: number | null; tenant_infrastructure: { count: number }[] }[]>(),
        "list shared data planes",
      );
      const plane = planes.find((p) => p.max_tenants === null || (p.tenant_infrastructure[0]?.count ?? 0) < p.max_tenants);
      if (!plane) {
        throw new RetryableError("no shared data plane with free capacity; register one under Platform → Infrastructure");
      }
      await exec(
        d.cp.from("tenant_infrastructure").upsert({ tenant_id: d.tenant.id, model, data_plane_id: plane.id, status: "provisioning" }),
        "record tenant infrastructure",
      );
      return { dataPlaneId: plane.id };
    },

    [STEP.createDatabaseProject]: async ({ state }) => {
      d.db.assertConfigured();
      const dataPlaneId = (state.dataPlaneId as string | undefined) ?? randomUUID();
      let ref = state.projectRef as string | undefined;
      if (!ref) {
        const existing = await d.db.findProjectByName(projectName);
        if (existing) {
          ref = existing.ref;
        } else {
          const dbPassword = randomBytes(24).toString("base64url");
          await putSecret("data_plane", dataPlaneId, "db_password", dbPassword);
          ref = (await d.db.createProject({ name: projectName, region: d.region, dbPassword })).ref;
        }
      }
      await exec(
        d.cp.from("data_planes").upsert({
          id: dataPlaneId, name: projectName, kind: "dedicated", project_ref: ref, api_url: d.db.projectUrl(ref),
          anon_key: "pending", status: "provisioning", region: d.region, max_tenants: 1,
        }),
        "record dedicated data plane",
      );
      await exec(
        d.cp.from("tenant_infrastructure").upsert({ tenant_id: d.tenant.id, model, data_plane_id: dataPlaneId, status: "provisioning" }),
        "record tenant infrastructure",
      );
      return { dataPlaneId, projectRef: ref };
    },

    [STEP.waitForDatabase]: async ({ state }) => {
      const status = await d.db.getProjectStatus(state.projectRef as string);
      if (status === "ready") return;
      if (status === "failed") throw new PermanentError(`database project ${state.projectRef} failed to start`);
      throw new WaitError("database project is starting", 20_000);
    },

    [STEP.storeDatabaseKeys]: async ({ state }) => {
      const keys = await d.db.getApiKeys(state.projectRef as string);
      const dataPlaneId = state.dataPlaneId as string;
      const secretId = await putSecret("data_plane", dataPlaneId, "service_role_key", keys.serviceRoleKey);
      await exec(
        d.cp.from("data_planes").update({ anon_key: keys.anonKey, service_key_secret_id: secretId, status: "active" }).eq("id", dataPlaneId),
        "store data plane keys",
      );
    },

    [STEP.runTenantMigrations]: async ({ state }) => {
      const files = await loadTenantMigrations();
      const result = await applyTenantMigrations(d.db, state.projectRef as string, files);
      await exec(d.cp.from("data_planes").update({ schema_version: result.latest }).eq("id", state.dataPlaneId as string), "record schema version");
      await exec(d.cp.from("tenant_infrastructure").update({ schema_version: result.latest }).eq("tenant_id", d.tenant.id), "record schema version");
      return { migrationsApplied: result.applied.length, schemaVersion: result.latest };
    },

    [STEP.bootstrapTenantData]: async ({ state }) => {
      const dp = await dataPlaneAdmin(await loadDataPlane(d.cp, state.dataPlaneId as string));
      const { data: branchId, error } = await dp.rpc("bootstrap_tenant", {
        p_tenant_id: d.tenant.id, p_slug: d.tenant.slug, p_name: d.tenant.display_name, p_plan_code: d.plan.code,
        p_features: d.plan.features, p_limits: d.plan.limits, p_currency: d.tenant.currency,
        p_timezone: d.tenant.timezone, p_country: d.tenant.country,
      });
      if (error) throw new RetryableError(`bootstrap_tenant: ${error.message}`);
      return { defaultBranchId: branchId as string };
    },

    [STEP.createOwnerAccount]: async ({ state }) => {
      const dp = await dataPlaneAdmin(await loadDataPlane(d.cp, state.dataPlaneId as string));
      let userId = state.ownerUserId as string | undefined;
      if (!userId) {
        const { data: found, error: findErr } = await dp.rpc("find_auth_user_id", { p_email: d.tenant.owner_email });
        if (findErr) throw new RetryableError(`find owner: ${findErr.message}`);
        userId = (found as string | null) ?? undefined;
      }
      if (!userId) {
        // Supabase emails the owner a link to set their password.
        const { data, error } = await dp.auth.admin.inviteUserByEmail(d.tenant.owner_email, {
          // The email template appends /auth/confirm to this (docs/DEPLOYMENT.md).
          redirectTo: `${d.appUrl}/t/${d.tenant.slug}`,
          data: { full_name: d.tenant.owner_name },
        });
        if (error) throw new RetryableError(`invite owner: ${error.message}`);
        userId = data.user.id;
      }
      const { error } = await dp.rpc("attach_tenant_owner", {
        p_tenant_id: d.tenant.id, p_user_id: userId, p_display_name: d.tenant.owner_name,
      });
      if (error) throw new RetryableError(`attach owner: ${error.message}`);
      return { ownerUserId: userId };
    },

    [STEP.createDeploymentProject]: async ({ state }) => {
      d.deploy.assertConfigured();
      const dp = await loadDataPlane(d.cp, state.dataPlaneId as string);
      // The dedicated deployment receives ONLY its own data-plane credentials —
      // never control-plane keys — so a compromised deployment cannot reach other tenants.
      if (!dp.serviceKeySecretId) throw new RetryableError("data plane service key not stored yet");
      const serviceKey = await getSecret(dp.serviceKeySecretId, "data_plane", dp.id, "service_role_key");
      const { projectId } = await d.deploy.ensureProject({
        name: projectName,
        env: {
          DEDICATED_TENANT_ID: d.tenant.id,
          DEDICATED_TENANT_SLUG: d.tenant.slug,
          DEDICATED_TENANT_NAME: d.tenant.display_name,
          DEDICATED_DATA_PLANE_URL: dp.url,
          DEDICATED_DATA_PLANE_ANON_KEY: dp.anonKey,
        },
        secretEnv: { DEDICATED_DATA_PLANE_SERVICE_ROLE_KEY: serviceKey, CRON_SECRET: randomBytes(32).toString("base64url") },
      });
      const rows = await must(
        d.cp.from("tenant_deployments").upsert(
          { id: (state.deploymentRowId as string | undefined) ?? randomUUID(), tenant_id: d.tenant.id, provider: d.deploy.name,
            provider_project_id: projectId, project_name: projectName, status: "pending" },
        ).select("id"),
        "record deployment",
      ) as { id: string }[];
      await exec(d.cp.from("tenant_infrastructure").update({ deployment_id: rows[0].id }).eq("tenant_id", d.tenant.id), "link deployment");
      return { vercelProjectId: projectId, deploymentRowId: rows[0].id };
    },

    [STEP.deployApplication]: async ({ state }) => {
      if (state.providerDeploymentId) return;
      const r = await d.deploy.deploy({ projectId: state.vercelProjectId as string, projectName, gitRef: "main" });
      await exec(
        d.cp.from("tenant_deployments").update({ provider_deployment_id: r.deploymentId, url: r.url, status: "building", git_ref: "main" })
          .eq("id", state.deploymentRowId as string),
        "record deployment",
      );
      return { providerDeploymentId: r.deploymentId, deploymentUrl: r.url };
    },

    [STEP.waitForDeployment]: async ({ state }) => {
      const s = await d.deploy.getDeploymentState(state.providerDeploymentId as string);
      if (s === "ready") {
        await exec(d.cp.from("tenant_deployments").update({ status: "ready" }).eq("id", state.deploymentRowId as string), "mark deployment ready");
        return;
      }
      if (s === "error" || s === "cancelled") {
        await exec(d.cp.from("tenant_deployments").update({ status: "error", last_error: `deployment ${s}` }).eq("id", state.deploymentRowId as string), "mark deployment failed");
        // A fresh deployment is attempted on retry.
        throw new RetryableError(`deployment ${s}`);
      }
      throw new WaitError("deployment is building", 30_000);
    },

    [STEP.configureDomain]: async ({ state }) => {
      const domains = await must(
        d.cp.from("tenant_domains").select("id, hostname, kind").eq("tenant_id", d.tenant.id).neq("verification_status", "removed")
          .returns<{ id: string; hostname: string; kind: string }[]>(),
        "load domains",
      );
      const targets = domains.length ? domains : [{ id: null, hostname: `${d.tenant.slug}.${d.rootDomain}`, kind: "platform_subdomain" }];
      for (const t of targets) {
        const r = await d.deploy.addDomain(state.vercelProjectId as string, t.hostname);
        await exec(
          d.cp.from("tenant_domains").upsert(
            { ...(t.id ? { id: t.id } : {}), tenant_id: d.tenant.id, hostname: t.hostname, kind: t.kind,
              is_primary: !domains.length || undefined,
              verification_status: r.verified ? "verified" : "pending",
              verification_data: (r.verification ?? {}) as object, verified_at: r.verified ? new Date().toISOString() : null },
            { onConflict: "hostname" },
          ),
          "record domain",
        );
      }
    },

    [STEP.createSubscription]: async () => {
      const live = await must(
        d.cp.from("tenant_subscriptions").select("id").eq("tenant_id", d.tenant.id)
          .in("status", ["trialing", "active", "past_due", "grace"]).returns<{ id: string }[]>(),
        "check subscription",
      );
      if (live.length) return { subscriptionId: live[0].id };
      const cycle = d.tenant.requested_billing_cycle;
      const price = cycle === "annual" ? d.plan.price_annual_minor : d.plan.price_monthly_minor;
      if (price === null) throw new PermanentError(`plan ${d.plan.code} has no ${cycle} price`);
      const start = new Date();
      const trialEnd = new Date(start.getTime() + d.plan.trial_days * 86_400_000);
      const periodEnd = d.plan.trial_days > 0 ? trialEnd
        : new Date(start.getTime() + (cycle === "annual" ? 365 : 30) * 86_400_000);
      const rows = await must(
        d.cp.from("tenant_subscriptions").insert({
          tenant_id: d.tenant.id, plan_id: d.plan.id, status: d.plan.trial_days > 0 ? "trialing" : "active",
          billing_cycle: cycle, price_minor: price, currency: d.plan.currency,
          trial_ends_at: d.plan.trial_days > 0 ? trialEnd.toISOString() : null,
          current_period_start: start.toISOString(), current_period_end: periodEnd.toISOString(),
        }).select("id"),
        "create subscription",
      ) as { id: string }[];
      return { subscriptionId: rows[0].id };
    },

    [STEP.activate]: async ({ state }) => {
      // Final gate: verify the data plane answers for this tenant before activating.
      const dp = await dataPlaneAdmin(await loadDataPlane(d.cp, state.dataPlaneId as string));
      const { data: t, error } = await dp.from("tenants").select("id").eq("id", d.tenant.id).maybeSingle();
      if (error || !t) throw new RetryableError(`activation check failed: tenant not present in data plane`);
      const { data: owner } = await dp.from("staff_profiles").select("id").eq("tenant_id", d.tenant.id).eq("status", "active").limit(1);
      if (!owner?.length) throw new RetryableError("activation check failed: no active owner");

      const now = new Date().toISOString();
      await exec(d.cp.from("tenant_infrastructure").update({ status: "ready", provisioned_at: now }).eq("tenant_id", d.tenant.id), "mark infrastructure ready");
      await exec(d.cp.from("tenants").update({ status: "active", activated_at: now }).eq("id", d.tenant.id), "activate tenant");
      await exec(
        d.cp.from("platform_audit_logs").insert({ actor_type: "system", action: "tenant.activated", target_type: "tenant", target_id: d.tenant.id, tenant_id: d.tenant.id }),
        "audit",
      );
      invalidateTenantCache(d.tenant.slug);
    },
  };
}
