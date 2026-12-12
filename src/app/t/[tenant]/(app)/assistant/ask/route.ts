import { NextResponse, type NextRequest } from "next/server";
import { loadStaffContext } from "@/lib/auth/tenant";
import { isSameOrigin } from "@/lib/http/same-origin";
import { staffBranches } from "@/lib/inventory/server";
import { AskBody, normaliseHistory } from "@/domain/assistant/assistant";
import { localToday } from "@/domain/reports/reports";
import { anthropicTurn, assistantConfigured, assistantModel, describeApiError, runAgent, type AgentEvent } from "@/lib/assistant/agent";
import { runTool, toolDefinitions, toolLabel, toolsFor } from "@/lib/assistant/tools";
import { systemBlocks } from "@/lib/assistant/prompt";

export const maxDuration = 120;

const json = (status: number, error: string) => NextResponse.json({ error }, { status, headers: { "cache-control": "no-store" } });

/**
 * Asks the assistant one question. Streams newline-delimited JSON events
 * ({type:"status"|"text"|"error"|"done"}). Checks, in order: same origin, staff
 * session, assistant.use (role + plan), then in SQL (assistant_begin) the
 * business's on/off switch and the rate limits.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ tenant: string }> }) {
  if (!isSameOrigin(req)) return json(403, "Cross-site request refused.");
  if (!req.headers.get("content-type")?.startsWith("application/json")) return json(415, "JSON body required.");
  const { tenant: slug } = await params;
  const gate = await loadStaffContext(slug);
  if (gate.kind !== "ok") return json(401, "Please sign in again.");
  const ctx = gate.ctx;
  if (!ctx.can("assistant.use")) return json(403, ctx.roleCan("assistant.use") ? "The AI assistant is not included in your plan." : "Your role cannot use the assistant.");
  if (!assistantConfigured()) return json(503, "The AI assistant is not set up on this server yet.");

  const raw = await req.text();
  if (raw.length > 64_000) return json(413, "That conversation is too long. Start a new one.");
  let body;
  try { body = AskBody.parse(JSON.parse(raw)); } catch { return json(400, "That question could not be read."); }

  const { data: usageId, error: beginError } = await ctx.db.rpc("assistant_begin", { p_tenant: ctx.tenant.id });
  if (beginError) {
    const status = beginError.hint === "assistant_limit" ? 429 : 403;
    return json(status, beginError.hint === "assistant_off" ? "The assistant is switched off for this business." : beginError.message);
  }

  const [{ data: profile }, branches] = await Promise.all([
    ctx.db.from("business_profile").select("display_name, timezone, currency").eq("tenant_id", ctx.tenant.id)
      .maybeSingle<{ display_name: string; timezone: string; currency: string }>(),
    staffBranches(ctx),
  ]);
  const timezone = profile?.timezone || "Asia/Kolkata";
  const tools = toolsFor(ctx);
  const model = assistantModel();

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (e: AgentEvent) => controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
      let outcome: "ok" | "refused" | "error" | "incomplete" = "error";
      let usage = { input: 0, output: 0, cacheRead: 0, toolCalls: 0 };
      try {
        const res = await runAgent({
          model,
          system: systemBlocks({
            businessName: profile?.display_name ?? ctx.tenant.displayName,
            today: localToday(new Date(), timezone), timezone, currency: profile?.currency ?? "INR",
            staffName: ctx.displayName, roleName: ctx.role.name, branches, canSeeProfit: ctx.can("reports.financial"),
          }),
          tools: toolDefinitions(tools),
          history: normaliseHistory(body.history),
          question: body.question,
        }, anthropicTurn(), (name, input) => runTool(ctx, tools, name, input), toolLabel, emit);
        outcome = res.outcome;
        usage = res.usage;
      } catch (err) {
        console.error(JSON.stringify({ level: "error", msg: "assistant request failed", tenant: ctx.tenant.id, error: String(err) }));
        emit({ type: "error", text: describeApiError(err) });
      } finally {
        await ctx.db.rpc("assistant_finish", {
          p_usage: usageId, p_outcome: outcome, p_model: model, p_input: usage.input, p_output: usage.output,
          p_cache_read: usage.cacheRead, p_tool_calls: usage.toolCalls,
        });
        emit({ type: "done", outcome });
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}
