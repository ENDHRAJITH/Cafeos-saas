import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { runBillingWorker } from "@/lib/billing/worker";
import { isControlPlaneConfigured } from "@/lib/env";

export const maxDuration = 60;

function authorized(req: NextRequest): boolean {
  const expected = process.env.CRON_SECRET;
  const got = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  if (!expected || got.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

/** Daily: invoices, overdue / limited subscriptions, data-plane sync, emails, usage. */
async function handle(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!isControlPlaneConfigured()) return NextResponse.json({ skipped: "no control plane (dedicated deployment)" });
  try {
    const result = await runBillingWorker({ budgetMs: 50_000 });
    console.log(JSON.stringify({ level: "info", msg: "billing run", ...result }));
    return NextResponse.json(result);
  } catch (err) {
    console.error(JSON.stringify({ level: "error", msg: "billing run failed", error: String(err) }));
    return NextResponse.json({ error: "billing failed" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
