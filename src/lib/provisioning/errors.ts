/** Thrown by a step that must be retried later with backoff (counts as a failure). */
export class RetryableError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = "RetryableError";
  }
}

/** Thrown when retrying cannot help (bad input, rejected by provider). Fails the job. */
export class PermanentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentError";
  }
}

/** Not a failure: the step is waiting on a provider (project still starting). Re-run after delay. */
export class WaitError extends Error {
  constructor(message: string, readonly retryAfterMs: number) {
    super(message);
    this.name = "WaitError";
  }
}

/** The adapter for a provider has no credentials. Fails the job with an actionable message. */
export class ProviderNotConfiguredError extends PermanentError {
  constructor(provider: string, missing: string[]) {
    super(`${provider} is not configured (missing: ${missing.join(", ")}). See docs/ENVIRONMENT.md.`);
    this.name = "ProviderNotConfiguredError";
  }
}
