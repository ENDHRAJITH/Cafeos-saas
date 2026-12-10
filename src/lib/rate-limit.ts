import "server-only";
import { controlPlaneAdmin } from "@/lib/supabase/control-plane";
import { isDedicatedMode } from "@/lib/env";

/**
 * Distributed fixed-window rate limit backed by the control-plane database
 * (works across serverless instances). Fails closed: if the limiter is
 * unavailable the request is refused rather than allowed unlimited.
 *
 * Dedicated deployments have no control-plane access and fall back to a
 * per-instance in-memory window (documented limitation; put a WAF / Vercel
 * Firewall rule in front of enterprise deployments).
 */
const local = new Map<string, { window: number; hits: number }>();

function localHit(key: string, max: number, windowSeconds: number) {
  const window = Math.floor(Date.now() / 1000 / windowSeconds);
  const cur = local.get(key);
  const hits = cur && cur.window === window ? cur.hits + 1 : 1;
  local.set(key, { window, hits });
  if (local.size > 10_000) local.clear();
  return hits <= max;
}

export async function rateLimit(key: string, max: number, windowSeconds: number): Promise<boolean> {
  if (isDedicatedMode()) return localHit(key, max, windowSeconds);
  try {
    const { data, error } = await controlPlaneAdmin().rpc("cp_rate_limit_hit", {
      p_key: key, p_window_seconds: windowSeconds, p_max: max,
    });
    if (error) throw new Error(error.message);
    return data === true;
  } catch (err) {
    console.error(JSON.stringify({ level: "error", msg: "rate limiter unavailable", error: String(err) }));
    return false;
  }
}
