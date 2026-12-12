import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { runNotificationWorker } from "@/lib/whatsapp/worker";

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
    const result = await runNotificationWorker({ budgetMs: 50_000 });
    console.log(JSON.stringify({ level: "info", msg: "notification worker run", ...result }));
    return NextResponse.json(result);
  } catch (err) {
    console.error(JSON.stringify({ level: "error", msg: "notification worker failed", error: String(err) }));
    return NextResponse.json({ error: "worker failed" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
