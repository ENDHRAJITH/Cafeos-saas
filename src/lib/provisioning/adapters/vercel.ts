import { ProviderNotConfiguredError } from "../errors";
import { providerFetch } from "./http";
import type { DeploymentProvider, DeploymentState } from "./types";

/**
 * Vercel REST API adapter for Enterprise dedicated deployments.
 *
 * STATUS: implemented against the public Vercel REST API reference; not yet
 * exercised against a live team from this codebase. Requires a token with
 * project + deployment scope and the Git repository connected to the team.
 */
type Config = { token?: string; teamId?: string; gitRepo?: string; baseUrl?: string };

export class VercelAdapter implements DeploymentProvider {
  readonly name = "vercel";
  private readonly base: string;

  constructor(private readonly cfg: Config) {
    this.base = cfg.baseUrl ?? "https://api.vercel.com";
  }

  assertConfigured() {
    const missing = [!this.cfg.token && "VERCEL_TOKEN", !this.cfg.gitRepo && "VERCEL_GIT_REPO"].filter(Boolean) as string[];
    if (missing.length) throw new ProviderNotConfiguredError("Vercel", missing);
  }

  private url(path: string) {
    const u = new URL(path, this.base);
    if (this.cfg.teamId) u.searchParams.set("teamId", this.cfg.teamId);
    return u.toString();
  }

  private req<T>(path: string, init: RequestInit = {}) {
    this.assertConfigured();
    return providerFetch<T>("vercel", this.url(path), {
      ...init,
      headers: { authorization: `Bearer ${this.cfg.token}`, ...init.headers },
    });
  }

  async ensureProject(input: { name: string; env: Record<string, string>; secretEnv: Record<string, string> }) {
    let projectId: string;
    try {
      const existing = await this.req<{ id: string }>(`/v9/projects/${encodeURIComponent(input.name)}`);
      projectId = existing.id;
    } catch {
      const created = await this.req<{ id: string }>("/v11/projects", {
        method: "POST",
        body: JSON.stringify({
          name: input.name,
          framework: "nextjs",
          gitRepository: { type: "github", repo: this.cfg.gitRepo },
        }),
      });
      projectId = created.id;
    }
    const vars = [
      ...Object.entries(input.env).map(([key, value]) => ({ key, value, type: "plain" })),
      ...Object.entries(input.secretEnv).map(([key, value]) => ({ key, value, type: "encrypted" })),
    ].map((v) => ({ ...v, target: ["production", "preview"] }));
    if (vars.length) {
      // upsert=true makes re-runs idempotent
      await this.req(`/v10/projects/${projectId}/env?upsert=true`, { method: "POST", body: JSON.stringify(vars) });
    }
    return { projectId };
  }

  async deploy(input: { projectId: string; projectName: string; gitRef: string }) {
    const [org, repo] = (this.cfg.gitRepo ?? "").split("/");
    const d = await this.req<{ id: string; url: string }>("/v13/deployments", {
      method: "POST",
      body: JSON.stringify({
        name: input.projectName,
        project: input.projectId,
        target: "production",
        gitSource: { type: "github", org, repo, ref: input.gitRef },
      }),
    });
    return { deploymentId: d.id, url: `https://${d.url}` };
  }

  async getDeploymentState(deploymentId: string): Promise<DeploymentState> {
    const d = await this.req<{ readyState?: string; status?: string }>(`/v13/deployments/${encodeURIComponent(deploymentId)}`);
    const s = d.readyState ?? d.status;
    if (s === "READY") return "ready";
    if (s === "ERROR") return "error";
    if (s === "CANCELED") return "cancelled";
    if (s === "BUILDING" || s === "QUEUED" || s === "INITIALIZING") return "building";
    return "unknown";
  }

  async addDomain(projectId: string, domain: string) {
    const r = await this.req<{ verified: boolean; verification?: unknown }>(`/v10/projects/${projectId}/domains`, {
      method: "POST",
      body: JSON.stringify({ name: domain }),
    });
    return { verified: r.verified, verification: r.verification ?? null };
  }
}
