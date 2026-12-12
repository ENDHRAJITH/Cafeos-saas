import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { rotateSecrets } from "@/lib/maintenance/rotate-secrets";

export const maxDuration = 60;

function authorized(req: NextRequest): boolean {
  const expected = process.env.CRON_SECRET;
  const got = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  if (!expected || got.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

/** Daily: re-encrypt secrets still on an older key version (no-op when all are current). */
async function handle(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    const rotation = await rotateSecrets({ budgetMs: 45_000 });
    console.log(JSON.stringify({ level: rotation.failed || rotation.skipped_missing_key ? "warn" : "info", msg: "maintenance run", rotation }));
    return NextResponse.json({ rotation });
  } catch (err) {
    console.error(JSON.stringify({ level: "error", msg: "maintenance run failed", error: String(err) }));
    return NextResponse.json({ error: "maintenance failed" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
