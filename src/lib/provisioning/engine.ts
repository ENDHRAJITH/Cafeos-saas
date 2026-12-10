import { advanceStatus, backoffMs, milestoneAfter, type JobStatus, type StepName } from "./plan";
import { PermanentError, WaitError } from "./errors";

/**
 * Provisioning engine. Pure orchestration: persistence and side effects are
 * injected, which keeps it unit-testable and provider-agnostic.
 *
 * Guarantees
 *  - Steps run in the frozen order; completed steps are never re-run.
 *  - Each step must be idempotent (it may be re-run if the worker crashes
 *    after the side effect but before progress was saved).
 *  - Progress (completed step + state outputs) is saved after every step.
 *  - WaitError reschedules without consuming the failure budget.
 *  - Other errors back off exponentially until max_attempts, then fail.
 *  - The tenant is activated only by the final `activate` step.
 */
export type JobState = Record<string, unknown>;

export type Job = {
  id: string;
  tenantId: string;
  status: JobStatus;
  steps: StepName[];
  completedSteps: StepName[];
  state: JobState;
  attempts: number;
  maxAttempts: number;
};

export type JobPatch = Partial<{
  status: JobStatus;
  completedSteps: StepName[];
  currentStep: StepName | null;
  state: JobState;
  attempts: number;
  nextRunAt: Date;
  lastError: string | null;
  finished: boolean;
  releaseLease: boolean;
}>;

export interface JobStore {
  save(jobId: string, patch: JobPatch): Promise<void>;
  log(jobId: string, level: "info" | "warn" | "error", step: StepName | null, message: string, data?: JobState): Promise<void>;
  /** Called once when the job fails permanently (marks tenant provisioning_failed). */
  onFailed(job: Job, error: string): Promise<void>;
}

export type StepContext = { job: Job; state: JobState };
/** Returns outputs merged into job.state (e.g. { projectRef }). */
export type StepHandler = (ctx: StepContext) => Promise<JobState | void>;

export type RunOptions = {
  deadline?: number;          // epoch ms: stop before serverless timeout
  now?: () => number;
  random?: () => number;
};

export type RunOutcome =
  | { result: "completed" }
  | { result: "waiting"; step: StepName; retryAfterMs: number }
  | { result: "retry_scheduled"; step: StepName; error: string; retryAfterMs: number }
  | { result: "failed"; step: StepName; error: string }
  | { result: "yielded" };

export async function runJob(
  job: Job,
  handlers: Partial<Record<StepName, StepHandler>>,
  store: JobStore,
  opts: RunOptions = {},
): Promise<RunOutcome> {
  const now = opts.now ?? Date.now;
  let status = job.status;
  const completed = [...job.completedSteps];
  let state: JobState = { ...job.state };

  for (const step of job.steps) {
    if (completed.includes(step)) continue;

    if (opts.deadline && now() > opts.deadline) {
      await store.save(job.id, { releaseLease: true, nextRunAt: new Date(now()) });
      return { result: "yielded" };
    }

    const handler = handlers[step];
    await store.save(job.id, { currentStep: step, status: advanceStatus(status, null) });
    status = advanceStatus(status, null);

    try {
      if (!handler) throw new PermanentError(`no handler registered for step "${step}"`);
      const output = await handler({ job: { ...job, status, completedSteps: completed, state }, state });
      state = { ...state, ...(output ?? {}) };
      completed.push(step);
      status = advanceStatus(status, milestoneAfter(step));
      await store.save(job.id, { completedSteps: [...completed], state, status, lastError: null });
      await store.log(job.id, "info", step, `step completed`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);

      if (err instanceof WaitError) {
        await store.save(job.id, { nextRunAt: new Date(now() + err.retryAfterMs), releaseLease: true, state });
        await store.log(job.id, "info", step, `waiting: ${message}`);
        return { result: "waiting", step, retryAfterMs: err.retryAfterMs };
      }

      const attempts = job.attempts + 1;
      if (err instanceof PermanentError || attempts >= job.maxAttempts) {
        await store.save(job.id, { status: "failed", attempts, lastError: message, finished: true, releaseLease: true, state });
        await store.log(job.id, "error", step, `failed permanently: ${message}`);
        await store.onFailed({ ...job, attempts, state }, message);
        return { result: "failed", step, error: message };
      }

      const delay = backoffMs(attempts, opts.random);
      await store.save(job.id, {
        attempts, lastError: message, nextRunAt: new Date(now() + delay), releaseLease: true, state,
      });
      await store.log(job.id, "warn", step, `attempt ${attempts}/${job.maxAttempts} failed: ${message}`);
      return { result: "retry_scheduled", step, error: message, retryAfterMs: delay };
    }
  }

  await store.save(job.id, { status: "active", finished: true, releaseLease: true, currentStep: null });
  await store.log(job.id, "info", null, "provisioning completed");
  return { result: "completed" };
}
