import "server-only";
import { headers } from "next/headers";
import { controlPlaneAdmin } from "@/lib/supabase/control-plane";

export async function requestMeta() {
  const h = await headers();
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = forwarded || h.get("x-real-ip") || null;
  return { ip: ip && /^[0-9a-fA-F:.]+$/.test(ip) ? ip : null, userAgent: h.get("user-agent")?.slice(0, 300) ?? null };
}

export type PlatformAuditEntry = {
  actorId: string | null;
  actorType: "platform_user" | "tenant_owner" | "system" | "webhook" | "anonymous";
  action: string;
  targetType?: string;
  targetId?: string;
  tenantId?: string | null;
  metadata?: Record<string, unknown>;
};

/** Writes an append-only platform audit record. Failures are logged, never swallowed silently. */
export async function auditPlatform(entry: PlatformAuditEntry) {
  const meta = await requestMeta();
  const { error } = await controlPlaneAdmin().from("platform_audit_logs").insert({
    actor_id: entry.actorId,
    actor_type: entry.actorType,
    action: entry.action,
    target_type: entry.targetType ?? null,
    target_id: entry.targetId ?? null,
    tenant_id: entry.tenantId ?? null,
    ip_address: meta.ip,
    user_agent: meta.userAgent,
    metadata: entry.metadata ?? {},
  });
  if (error) console.error(JSON.stringify({ level: "error", msg: "audit write failed", action: entry.action, error: error.message }));
}
