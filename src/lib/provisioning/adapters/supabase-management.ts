import { ProviderNotConfiguredError } from "../errors";
import { providerFetch } from "./http";
import type { DatabaseProjectStatus, DatabaseProvider } from "./types";

/**
 * Supabase Management API adapter (https://api.supabase.com/v1).
 *
 * STATUS: implemented against the public Management API reference; it has not
 * been exercised against a live organisation from this codebase yet. Project
 * creation is subject to the organisation's plan and project limits — failures
 * surface as provisioning job errors, never as silent success.
 */
type Config = { token?: string; orgId?: string; dbPlan?: string; baseUrl?: string };

export class SupabaseManagementAdapter implements DatabaseProvider {
  readonly name = "supabase";
  private readonly base: string;

  constructor(private readonly cfg: Config) {
    this.base = cfg.baseUrl ?? "https://api.supabase.com/v1";
  }

  assertConfigured() {
    const missing = [!this.cfg.token && "SUPABASE_MANAGEMENT_TOKEN", !this.cfg.orgId && "SUPABASE_ORG_ID"].filter(Boolean) as string[];
    if (missing.length) throw new ProviderNotConfiguredError("Supabase Management API", missing);
  }

  private req<T>(path: string, init: RequestInit = {}) {
    this.assertConfigured();
    return providerFetch<T>("supabase", `${this.base}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${this.cfg.token}`, ...init.headers },
    });
  }

  async findProjectByName(name: string) {
    const projects = await this.req<{ id: string; ref?: string; name: string; organization_id: string }[]>("/projects");
    const p = projects.find((x) => x.name === name && x.organization_id === this.cfg.orgId);
    return p ? { ref: p.ref ?? p.id } : null;
  }

  async createProject(input: { name: string; region: string; dbPassword: string }) {
    const body: Record<string, unknown> = {
      name: input.name,
      organization_id: this.cfg.orgId,
      region: input.region,
      db_pass: input.dbPassword,
    };
    if (this.cfg.dbPlan) body.desired_instance_size = this.cfg.dbPlan;
    const p = await this.req<{ id: string; ref?: string }>("/projects", { method: "POST", body: JSON.stringify(body) });
    return { ref: p.ref ?? p.id };
  }

  async getProjectStatus(ref: string): Promise<DatabaseProjectStatus> {
    const p = await this.req<{ status: string }>(`/projects/${encodeURIComponent(ref)}`);
    if (p.status === "ACTIVE_HEALTHY") return "ready";
    if (["COMING_UP", "UNKNOWN", "RESTORING", "UPGRADING", "INIT_FAILED_RETRYING"].includes(p.status)) return "creating";
    if (["INIT_FAILED", "REMOVED", "PAUSED", "INACTIVE"].includes(p.status)) return "failed";
    return "unknown";
  }

  async getApiKeys(ref: string) {
    const keys = await this.req<{ name: string; api_key: string }[]>(`/projects/${encodeURIComponent(ref)}/api-keys?reveal=true`);
    const anonKey = keys.find((k) => k.name === "anon")?.api_key;
    const serviceRoleKey = keys.find((k) => k.name === "service_role")?.api_key;
    if (!anonKey || !serviceRoleKey) throw new Error("project API keys not available yet");
    return { anonKey, serviceRoleKey };
  }

  projectUrl(ref: string) {
    return `https://${ref}.supabase.co`;
  }

  runSql<T = unknown>(ref: string, sql: string) {
    return this.req<T>(`/projects/${encodeURIComponent(ref)}/database/query`, {
      method: "POST",
      body: JSON.stringify({ query: sql }),
      timeoutMs: 120_000,
    } as RequestInit);
  }
}
