import { describe, expect, it, vi } from "vitest";
import { runJob, type Job, type JobPatch, type JobStore, type StepHandler } from "@/lib/provisioning/engine";
import { advanceStatus, backoffMs, stepsFor, STEP, type StepName } from "@/lib/provisioning/plan";
import { PermanentError, ProviderNotConfiguredError, RetryableError, WaitError } from "@/lib/provisioning/errors";

function memoryStore() {
  const patches: JobPatch[] = [];
  const logs: string[] = [];
  const failed: string[] = [];
  const store: JobStore = {
    save: async (_id, p) => { patches.push(p); },
    log: async (_id, level, step, msg) => { logs.push(`${level}:${step}:${msg}`); },
    onFailed: async (_job, err) => { failed.push(err); },
  };
  const merged = () => Object.assign({}, ...patches) as JobPatch;
  return { store, patches, logs, failed, merged };
}

function job(model: "shared" | "dedicated_db" | "dedicated_deployment", over: Partial<Job> = {}): Job {
  return { id: "j1", tenantId: "t1", status: "pending", steps: stepsFor(model), completedSteps: [], state: {}, attempts: 0, maxAttempts: 3, ...over };
}

const ok = (out: Record<string, unknown> = {}): StepHandler => async () => out;
function all(steps: StepName[], override: Partial<Record<StepName, StepHandler>> = {}) {
  return Object.fromEntries(steps.map((s) => [s, override[s] ?? ok({ [s]: true })])) as Record<StepName, StepHandler>;
}

describe("provisioning plan", () => {
  it("shared tenants never create infrastructure", () => {
    expect(stepsFor("shared")).not.toContain(STEP.createDatabaseProject);
    expect(stepsFor("shared")).not.toContain(STEP.createDeploymentProject);
  });
  it("dedicated deployments include database and deployment, activation last", () => {
    const s = stepsFor("dedicated_deployment");
    expect(s.indexOf(STEP.runTenantMigrations)).toBeLessThan(s.indexOf(STEP.bootstrapTenantData));
    expect(s).toContain(STEP.deployApplication);
    expect(s.at(-1)).toBe(STEP.activate);
  });
  it("status never regresses", () => {
    expect(advanceStatus("migrations_completed", "database_created")).toBe("migrations_completed");
    expect(advanceStatus("pending", null)).toBe("in_progress");
  });
  it("backoff grows and is capped", () => {
    expect(backoffMs(1, () => 1)).toBe(30_000);
    expect(backoffMs(3, () => 1)).toBe(120_000);
    expect(backoffMs(20, () => 1)).toBe(3_600_000);
  });
});

describe("provisioning engine", () => {
  it("runs all steps, reports milestones and completes", async () => {
    const m = memoryStore();
    const j = job("dedicated_db");
    const res = await runJob(j, all(j.steps), m.store);
    expect(res).toEqual({ result: "completed" });
    const statuses = m.patches.map((p) => p.status).filter(Boolean);
    expect(statuses).toContain("database_created");
    expect(statuses).toContain("migrations_completed");
    expect(m.merged().status).toBe("active");
    expect(m.merged().completedSteps).toEqual(j.steps);
  });

  it("resumes after a crash without re-running completed steps", async () => {
    const m = memoryStore();
    const j = job("shared", { completedSteps: [STEP.allocateSharedDataPlane, STEP.bootstrapTenantData], state: { dataPlaneId: "dp1" } });
    const allocate = vi.fn(ok());
    const owner = vi.fn<StepHandler>(async ({ state }) => ({ sawDataPlane: state.dataPlaneId }));
    await runJob(j, all(j.steps, { [STEP.allocateSharedDataPlane]: allocate, [STEP.createOwnerAccount]: owner }), m.store);
    expect(allocate).not.toHaveBeenCalled();
    expect(owner).toHaveBeenCalledOnce();
    expect(m.merged().state).toMatchObject({ dataPlaneId: "dp1", sawDataPlane: "dp1" });
  });

  it("waits for slow providers without consuming retries", async () => {
    const m = memoryStore();
    const j = job("dedicated_db");
    const res = await runJob(j, all(j.steps, { [STEP.waitForDatabase]: async () => { throw new WaitError("starting", 20_000); } }), m.store, { now: () => 0 });
    expect(res).toMatchObject({ result: "waiting", retryAfterMs: 20_000 });
    expect(m.merged().attempts).toBeUndefined();
    expect(m.merged().nextRunAt).toEqual(new Date(20_000));
    expect(m.merged().releaseLease).toBe(true);
  });

  it("retries transient failures with backoff, keeping earlier progress", async () => {
    const m = memoryStore();
    const j = job("shared");
    const res = await runJob(j, all(j.steps, { [STEP.createOwnerAccount]: async () => { throw new RetryableError("smtp down"); } }), m.store, { now: () => 0, random: () => 1 });
    expect(res).toMatchObject({ result: "retry_scheduled", step: STEP.createOwnerAccount });
    expect(m.merged()).toMatchObject({ attempts: 1, lastError: "smtp down", nextRunAt: new Date(30_000) });
    expect(m.merged().completedSteps).toEqual([STEP.allocateSharedDataPlane, STEP.bootstrapTenantData]);
    expect(m.merged().status).not.toBe("active");
  });

  it("fails permanently after max attempts and never activates", async () => {
    const m = memoryStore();
    const j = job("shared", { attempts: 2, maxAttempts: 3 });
    const activate = vi.fn(ok());
    const res = await runJob(j, all(j.steps, { [STEP.bootstrapTenantData]: async () => { throw new Error("boom"); }, [STEP.activate]: activate }), m.store);
    expect(res).toMatchObject({ result: "failed" });
    expect(m.merged().status).toBe("failed");
    expect(m.failed).toEqual(["boom"]);
    expect(activate).not.toHaveBeenCalled();
  });

  it("missing provider credentials fail fast with an actionable message", async () => {
    const m = memoryStore();
    const j = job("dedicated_db");
    const res = await runJob(j, all(j.steps, {
      [STEP.createDatabaseProject]: async () => { throw new ProviderNotConfiguredError("Supabase Management API", ["SUPABASE_MANAGEMENT_TOKEN"]); },
    }), m.store);
    expect(res).toMatchObject({ result: "failed" });
    expect(m.failed[0]).toMatch(/SUPABASE_MANAGEMENT_TOKEN/);
  });

  it("a missing handler is a permanent error", async () => {
    const m = memoryStore();
    const j = job("shared");
    const res = await runJob(j, {}, m.store);
    expect(res).toMatchObject({ result: "failed", error: expect.stringMatching(/no handler/) });
  });

  it("yields before the serverless deadline", async () => {
    const m = memoryStore();
    const j = job("shared");
    let t = 0;
    const res = await runJob(j, all(j.steps, { [STEP.allocateSharedDataPlane]: async () => { t = 100; return {}; } }), m.store, { now: () => t, deadline: 50 });
    expect(res).toEqual({ result: "yielded" });
    expect(m.merged().completedSteps).toEqual([STEP.allocateSharedDataPlane]);
  });

  it("PermanentError is not retried", async () => {
    const m = memoryStore();
    const j = job("shared");
    const res = await runJob(j, all(j.steps, { [STEP.allocateSharedDataPlane]: async () => { throw new PermanentError("bad plan"); } }), m.store);
    expect(res).toMatchObject({ result: "failed" });
    expect(m.merged().attempts).toBe(1);
  });
});
