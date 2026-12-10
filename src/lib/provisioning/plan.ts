import type { InfrastructureModel } from "@/domain/plans/features";

/**
 * Ordered provisioning steps per infrastructure model. The plan is frozen into
 * provisioning_jobs.steps when the job is created, so changing this file never
 * alters jobs that are already running.
 */
export const STEP = {
  allocateSharedDataPlane: "allocate_shared_data_plane",
  createDatabaseProject: "create_database_project",
  waitForDatabase: "wait_for_database",
  storeDatabaseKeys: "store_database_keys",
  runTenantMigrations: "run_tenant_migrations",
  bootstrapTenantData: "bootstrap_tenant_data",
  createOwnerAccount: "create_owner_account",
  createDeploymentProject: "create_deployment_project",
  deployApplication: "deploy_application",
  waitForDeployment: "wait_for_deployment",
  configureDomain: "configure_domain",
  createSubscription: "create_subscription",
  activate: "activate",
} as const;
export type StepName = (typeof STEP)[keyof typeof STEP];

export function stepsFor(model: InfrastructureModel): StepName[] {
  const tail: StepName[] = [STEP.bootstrapTenantData, STEP.createOwnerAccount];
  const dedicatedDb: StepName[] = [
    STEP.createDatabaseProject, STEP.waitForDatabase, STEP.storeDatabaseKeys, STEP.runTenantMigrations,
  ];
  switch (model) {
    case "shared":
      return [STEP.allocateSharedDataPlane, ...tail, STEP.createSubscription, STEP.activate];
    case "dedicated_db":
      return [...dedicatedDb, ...tail, STEP.createSubscription, STEP.activate];
    case "dedicated_deployment":
      return [
        ...dedicatedDb, ...tail,
        STEP.createDeploymentProject, STEP.deployApplication, STEP.waitForDeployment, STEP.configureDomain,
        STEP.createSubscription, STEP.activate,
      ];
  }
}

export type JobStatus =
  | "pending" | "in_progress" | "database_created" | "migrations_completed" | "deployment_completed" | "active" | "failed";

/** The milestone status a job reaches once `step` has completed. */
export function milestoneAfter(step: StepName): JobStatus | null {
  switch (step) {
    case STEP.storeDatabaseKeys:
    case STEP.allocateSharedDataPlane:
      return "database_created";
    case STEP.runTenantMigrations:
      return "migrations_completed";
    case STEP.waitForDeployment:
      return "deployment_completed";
    default:
      return null;
  }
}

const ORDER: JobStatus[] = ["pending", "in_progress", "database_created", "migrations_completed", "deployment_completed", "active"];

/** Status never moves backwards when steps are re-run after a retry. */
export function advanceStatus(current: JobStatus, next: JobStatus | null): JobStatus {
  if (!next) return current === "pending" ? "in_progress" : current;
  return ORDER.indexOf(next) > ORDER.indexOf(current) ? next : current;
}

/** Exponential backoff with full jitter: 30s, 60s, 120s ... capped at 1h. */
export function backoffMs(failures: number, random: () => number = Math.random): number {
  const base = Math.min(30_000 * 2 ** Math.max(0, failures - 1), 3_600_000);
  return Math.round(base / 2 + random() * (base / 2));
}
