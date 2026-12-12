import { describe, expect, it, vi } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { AskBody, maskPhone, normaliseHistory, shapeForModel, ReportInput } from "@/domain/assistant/assistant";
import { parseReply } from "@/domain/assistant/markdown";
import { MAX_STEPS, runAgent, type AgentEvent, type ModelTurn } from "@/lib/assistant/agent";

const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3 } as Anthropic.Beta.BetaUsage;
const msg = (stop: Anthropic.Beta.BetaStopReason, content: Anthropic.Beta.BetaContentBlock[]) =>
  ({ id: "m", type: "message", role: "assistant", model: "x", content, stop_reason: stop, stop_sequence: null, usage }) as unknown as Anthropic.Beta.BetaMessage;
const text = (t: string) => ({ type: "text", text: t, citations: null }) as Anthropic.Beta.BetaContentBlock;
const toolUse = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input }) as Anthropic.Beta.BetaContentBlock;
const thinking = { type: "thinking", thinking: "", signature: "sig" } as Anthropic.Beta.BetaContentBlock;

const base = { model: "m", system: [], tools: [], history: [], question: "How were sales?" };

describe("assistant agent loop", () => {
  it("runs tools in parallel, returns results in one user message and replays the assistant turn verbatim", async () => {
    const calls: Anthropic.Beta.MessageCreateParamsNonStreaming[] = [];
    const turn: ModelTurn = vi.fn(async (params, onText) => {
      calls.push(structuredClone(params));
      if (calls.length === 1) return msg("tool_use", [thinking, toolUse("a", "get_report", { kind: "sales" }), toolUse("b", "low_stock", {})]);
      onText("Sales were ₹1,000.");
      return msg("end_turn", [text("Sales were ₹1,000.")]);
    });
    const runTool = vi.fn(async (name: string) => (name === "low_stock" ? { ok: false as const, error: "nope" } : { ok: true as const, data: { total_rupees: 1000 } }));
    const events: AgentEvent[] = [];
    const res = await runAgent(base, turn, runTool, (n) => `label:${n}`, (e) => events.push(e));

    expect(res.outcome).toBe("ok");
    expect(res.usage).toEqual({ input: 20, output: 10, cacheRead: 6, toolCalls: 2 });
    expect(runTool).toHaveBeenCalledTimes(2);
    const second = calls[1].messages;
    expect(second).toHaveLength(3);
    expect(second[1]).toEqual({ role: "assistant", content: [thinking, toolUse("a", "get_report", { kind: "sales" }), toolUse("b", "low_stock", {})] });
    const results = second[2].content as Anthropic.Beta.BetaToolResultBlockParam[];
    expect(results.map((r) => [r.tool_use_id, r.is_error ?? false])).toEqual([["a", false], ["b", true]]);
    expect(events.filter((e) => e.type === "status").map((e) => (e as { text: string }).text)).toEqual(["label:get_report", "label:low_stock"]);
    // Request shape: adaptive thinking, explicit effort, refusal fallback, never a forced tool_choice.
    expect(calls[0]).toMatchObject({ thinking: { type: "adaptive" }, output_config: { effort: "medium" }, fallbacks: "default" });
    expect(calls[0]).not.toHaveProperty("tool_choice");
  });

  it("reports refusals and cut-off answers instead of showing partial output as complete", async () => {
    const events: AgentEvent[] = [];
    const r1 = await runAgent(base, async () => msg("refusal", []), async () => ({ ok: true, data: null }), String, (e) => events.push(e));
    expect(r1.outcome).toBe("refused");
    const r2 = await runAgent(base, async () => msg("max_tokens", [text("partial")]), async () => ({ ok: true, data: null }), String, () => {});
    expect(r2.outcome).toBe("incomplete");
    expect(events.some((e) => e.type === "error")).toBe(true);
  });

  it("stops after the step limit", async () => {
    const turn: ModelTurn = async () => msg("tool_use", [toolUse("x", "menu_items", {})]);
    const res = await runAgent(base, turn, async () => ({ ok: true, data: {} }), String, () => {});
    expect(res.outcome).toBe("incomplete");
    expect(res.usage.toolCalls).toBe(MAX_STEPS);
  });

  it("sends earlier turns as plain text before the new question", async () => {
    let seen: Anthropic.Beta.BetaMessageParam[] = [];
    await runAgent({ ...base, history: [{ role: "user", text: "hi" }, { role: "assistant", text: "hello" }] },
      async (p) => { seen = p.messages; return msg("end_turn", [text("ok")]); }, async () => ({ ok: true, data: null }), String, () => {});
    expect(seen).toEqual([{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }, { role: "user", content: "How were sales?" }]);
  });
});

describe("assistant helpers", () => {
  it("shapes money into rupees, drops contact fields and caps lists", () => {
    const shaped = shapeForModel({ total_minor: 12345, customer_phone: "9876543210", items: Array.from({ length: 35 }, (_, i) => ({ qty: i, revenue_minor: "100" })) }) as {
      total_rupees: number; customer_phone?: string; items: unknown[] };
    expect(shaped.total_rupees).toBe(123.45);
    expect(shaped).not.toHaveProperty("customer_phone");
    expect(shaped.items).toHaveLength(31);
    expect(shaped.items[0]).toEqual({ qty: 0, revenue_rupees: 1 });
  });

  it("masks phones", () => {
    expect(maskPhone("+91 98765 43210")).toBe("••••••3210");
    expect(maskPhone("12")).toBe("••••");
    expect(maskPhone(null)).toBeNull();
  });

  it("validates tool input strictly", () => {
    expect(ReportInput.safeParse({ kind: "sales", from: "2026-12-01", to: "2026-12-07", branch_id: null }).success).toBe(true);
    expect(ReportInput.safeParse({ kind: "sales", from: "2026-12-01", to: "2026-12-07", branch_id: null, sql: "x" }).success).toBe(false);
    expect(ReportInput.safeParse({ kind: "drop", from: "x", to: "2026-12-07", branch_id: null }).success).toBe(false);
  });

  it("limits the request body and normalises history", () => {
    expect(AskBody.safeParse({ question: "x".repeat(1001) }).success).toBe(false);
    expect(normaliseHistory([
      { role: "assistant", text: "stray" }, { role: "user", text: "a" }, { role: "user", text: "b" }, { role: "assistant", text: "c" }, { role: "user", text: "d" },
    ])).toEqual([{ role: "user", text: "b" }, { role: "assistant", text: "c" }]);
  });

  it("parses the reply subset without HTML", () => {
    const blocks = parseReply("Sales are **up**.\n\n- Chai: 28\n- Sandwich: 8\n\n| Item | Qty |\n|---|---|\n| Chai | 28 |\n\n<script>alert(1)</script>");
    expect(blocks.map((b) => b.kind)).toEqual(["p", "ul", "table", "p"]);
    expect(blocks[0]).toEqual({ kind: "p", inline: [{ text: "Sales are ", bold: false }, { text: "up", bold: true }, { text: ".", bold: false }] });
    expect(blocks[3]).toEqual({ kind: "p", inline: [{ text: "<script>alert(1)</script>", bold: false }] });
  });
});
