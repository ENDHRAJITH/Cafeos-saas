import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { runPaymentReconcile } from "@/lib/payments/reconcile";

export const maxDuration = 60;

function authorized(req: NextRequest): boolean {
  const expected = process.env.CRON_SECRET;
  const got = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  if (!expected || got.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

/** Vercel Cron (GET) or any scheduler (POST) with `Authorization: Bearer $CRON_SECRET`. */
async function handle(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    const result = await runPaymentReconcile({ budgetMs: 50_000 });
    console.log(JSON.stringify({ level: "info", msg: "payment reconcile run", ...result }));
    return NextResponse.json(result);
  } catch (err) {
    console.error(JSON.stringify({ level: "error", msg: "payment reconcile failed", error: String(err) }));
    return NextResponse.json({ error: "reconcile failed" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
