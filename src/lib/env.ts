import "server-only";
import { z } from "zod";

/**
 * Server environment, validated lazily on first use so that `next build` works
 * without production secrets. Every variable is documented in docs/ENVIRONMENT.md.
 */
const serverEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: z.url().default("http://localhost:3000"),
  /** Root domain used for platform subdomains, e.g. cafeos.com */
  PLATFORM_ROOT_DOMAIN: z.string().default("localhost:3000"),

  // Control plane (master Supabase project). Required except in dedicated mode.
  CONTROL_PLANE_SUPABASE_URL: z.url().optional(),
  CONTROL_PLANE_SUPABASE_ANON_KEY: z.string().min(20).optional(),
  CONTROL_PLANE_SUPABASE_SERVICE_ROLE_KEY: z.string().min(20).optional(),
  /**
   * Postgres schema that holds the control-plane tables. "public" when the control plane has its
   * own Supabase project (recommended). "control" when it shares a project with the shared pool
   * (see docs/DEPLOYMENT.md, "One Supabase project"); that schema must be exposed in the Data API.
   */
  CONTROL_PLANE_DB_SCHEMA: z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/).default("public"),

  /** 32-byte key, base64. Encrypts data-plane keys and tenant integration credentials. */
  SECRETS_ENCRYPTION_KEY: z
    .string()
    .refine((v) => Buffer.from(v, "base64").length === 32, "must be 32 bytes, base64-encoded")
    .optional(),

  // Dedicated (Enterprise) deployment mode: the app serves exactly one tenant and
  // holds only that tenant's data-plane credentials — no control-plane keys.
  DEDICATED_TENANT_ID: z.uuid().optional(),
  DEDICATED_TENANT_SLUG: z.string().optional(),
  DEDICATED_TENANT_NAME: z.string().optional(),
  DEDICATED_DATA_PLANE_URL: z.url().optional(),
  DEDICATED_DATA_PLANE_ANON_KEY: z.string().optional(),
  DEDICATED_DATA_PLANE_SERVICE_ROLE_KEY: z.string().optional(),
  SECRETS_KEY_VERSION: z.coerce.number().int().positive().default(1),
  SECRETS_PREVIOUS_KEYS: z.string().optional(),

  /** Shared secret for Vercel Cron / scheduler calls to /api/cron/* */
  CRON_SECRET: z.string().min(24),

  // Optional provider credentials. When absent, the matching adapter reports
  // "not configured" instead of pretending to work.
  SUPABASE_MANAGEMENT_TOKEN: z.string().optional(),
  SUPABASE_ORG_ID: z.string().optional(),
  SUPABASE_DEFAULT_REGION: z.string().default("ap-south-1"),
  SUPABASE_DB_PLAN: z.string().optional(),
  VERCEL_TOKEN: z.string().optional(),
  VERCEL_TEAM_ID: z.string().optional(),
  VERCEL_GIT_REPO: z.string().optional(), // "owner/repo" used for dedicated deployments
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().default("CafeOS <no-reply@cafeos.local>"),
}).superRefine((v, ctx) => {
  const need = (keys: (keyof typeof v)[]) => keys.forEach((k) => {
    if (!v[k]) ctx.addIssue({ code: "custom", path: [k], message: v.DEDICATED_TENANT_ID ? "required in dedicated mode" : "required" });
  });
  if (v.DEDICATED_TENANT_ID) {
    need(["DEDICATED_TENANT_SLUG", "DEDICATED_TENANT_NAME", "DEDICATED_DATA_PLANE_URL", "DEDICATED_DATA_PLANE_ANON_KEY", "DEDICATED_DATA_PLANE_SERVICE_ROLE_KEY"]);
  } else {
    need(["CONTROL_PLANE_SUPABASE_URL", "CONTROL_PLANE_SUPABASE_ANON_KEY", "CONTROL_PLANE_SUPABASE_SERVICE_ROLE_KEY", "SECRETS_ENCRYPTION_KEY"]);
  }
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

let cached: ServerEnv | null = null;

export function env(): ServerEnv {
  if (cached) return cached;
  const parsed = serverEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid server environment. See docs/ENVIRONMENT.md\n${issues}`);
  }
  cached = parsed.data;
  return cached;
}

export function isDedicatedMode(): boolean {
  return Boolean(process.env.DEDICATED_TENANT_ID);
}

/** Narrowing helper for code paths that only exist on the multi-tenant platform. */
export function controlPlaneEnv() {
  const e = env();
  if (!e.CONTROL_PLANE_SUPABASE_URL || !e.CONTROL_PLANE_SUPABASE_ANON_KEY || !e.CONTROL_PLANE_SUPABASE_SERVICE_ROLE_KEY || !e.SECRETS_ENCRYPTION_KEY) {
    throw new Error("control plane is not available in this deployment");
  }
  return {
    url: e.CONTROL_PLANE_SUPABASE_URL,
    anonKey: e.CONTROL_PLANE_SUPABASE_ANON_KEY,
    serviceRoleKey: e.CONTROL_PLANE_SUPABASE_SERVICE_ROLE_KEY,
    schema: e.CONTROL_PLANE_DB_SCHEMA,
    secretsKey: e.SECRETS_ENCRYPTION_KEY,
    secretsKeyVersion: e.SECRETS_KEY_VERSION,
  };
}

/** True when the control plane is configured; used to render setup guidance instead of crashing. */
export function isControlPlaneConfigured(): boolean {
  return Boolean(
    process.env.CONTROL_PLANE_SUPABASE_URL &&
      process.env.CONTROL_PLANE_SUPABASE_ANON_KEY &&
      process.env.CONTROL_PLANE_SUPABASE_SERVICE_ROLE_KEY,
  );
}
