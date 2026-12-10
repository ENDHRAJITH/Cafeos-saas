import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { runProvisioningWorker } from "@/lib/provisioning/worker";

export const maxDuration = 60;

function authorized(req: NextRequest): boolean {
  const expected = process.env.CRON_SECRET;
  const got = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  if (!expected || got.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

/** Vercel Cron (GET) or any scheduler (POST) with `Authorization: Bearer $CRON_SECRET`. */
async function handle(req: NextRequest) {
  if (process.env.DEDICATED_TENANT_ID) return NextResponse.json({ error: "not available" }, { status: 404 });
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    const result = await runProvisioningWorker({ budgetMs: 50_000 });
    console.log(JSON.stringify({ level: "info", msg: "provisioning worker run", ...result }));
    return NextResponse.json(result);
  } catch (err) {
    console.error(JSON.stringify({ level: "error", msg: "provisioning worker failed", error: String(err) }));
    return NextResponse.json({ error: "worker failed" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
