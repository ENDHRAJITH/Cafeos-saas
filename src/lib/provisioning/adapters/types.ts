/**
 * Provider ports. Implementations: Supabase Management API and Vercel REST API.
 * Each method must be safe to call again with the same inputs (idempotent) or
 * detect that the resource already exists.
 */
export type DatabaseProjectStatus = "creating" | "ready" | "failed" | "unknown";

export interface DatabaseProvider {
  readonly name: string;
  /** Throws ProviderNotConfiguredError when credentials are missing. */
  assertConfigured(): void;
  findProjectByName(name: string): Promise<{ ref: string } | null>;
  createProject(input: { name: string; region: string; dbPassword: string }): Promise<{ ref: string }>;
  getProjectStatus(ref: string): Promise<DatabaseProjectStatus>;
  getApiKeys(ref: string): Promise<{ anonKey: string; serviceRoleKey: string }>;
  projectUrl(ref: string): string;
  /** Executes SQL as the database owner. Used for migrations. */
  runSql<T = unknown>(ref: string, sql: string): Promise<T>;
}

export type DeploymentState = "building" | "ready" | "error" | "cancelled" | "unknown";

export interface DeploymentProvider {
  readonly name: string;
  assertConfigured(): void;
  ensureProject(input: { name: string; env: Record<string, string>; secretEnv: Record<string, string> }): Promise<{ projectId: string }>;
  deploy(input: { projectId: string; projectName: string; gitRef: string }): Promise<{ deploymentId: string; url: string }>;
  getDeploymentState(deploymentId: string): Promise<DeploymentState>;
  addDomain(projectId: string, domain: string): Promise<{ verified: boolean; verification: unknown }>;
}
