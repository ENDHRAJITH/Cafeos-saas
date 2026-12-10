import { NextResponse, type NextRequest } from "next/server";
import { controlPlaneAdmin } from "@/lib/supabase/control-plane";
import { isControlPlaneConfigured, isDedicatedMode } from "@/lib/env";

/**
 * Liveness: GET /api/health
 * Readiness: GET /api/health?deep=1 (checks the control-plane database). Reports
 * only up/down per dependency — never versions, hosts or error details.
 */
export async function GET(req: NextRequest) {
  if (req.nextUrl.searchParams.get("deep") !== "1") {
    return NextResponse.json({ status: "ok" }, { headers: { "cache-control": "no-store" } });
  }
  const checks: Record<string, "up" | "down" | "not_configured"> = {};
  if (isDedicatedMode()) {
    checks.mode = "up";
  } else if (!isControlPlaneConfigured()) {
    checks.control_plane = "not_configured";
  } else {
    const started = Date.now();
    const { error } = await controlPlaneAdmin().from("subscription_plans").select("id", { head: true, count: "exact" });
    checks.control_plane = error ? "down" : "up";
    if (Date.now() - started > 2000) checks.control_plane_latency = "down";
  }
  const healthy = Object.values(checks).every((v) => v === "up");
  return NextResponse.json({ status: healthy ? "ok" : "degraded", checks }, { status: healthy ? 200 : 503, headers: { "cache-control": "no-store" } });
}
