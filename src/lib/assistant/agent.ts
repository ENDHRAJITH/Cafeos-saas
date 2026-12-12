import "server-only";
import Anthropic from "@anthropic-ai/sdk";

/**
 * The assistant's agent loop on the Claude Messages API (manual loop: each tool
 * call is permission-checked, logged and run under the staff member's session).
 *
 * History rules (preserved thinking): within one question the assistant turns are
 * appended exactly as returned, thinking blocks included. Earlier questions come
 * back from the browser as plain text only, so no thinking block from an earlier
 * request is ever replayed, and nothing before the current turn is edited.
 */

export const DEFAULT_MODEL = "claude-opus-5-5";
export const MAX_STEPS = 6;

export type AgentEvent =
  | { type: "status"; text: string }
  | { type: "text"; text: string }
  | { type: "done"; outcome: AgentOutcome }
  | { type: "error"; text: string };
export type AgentOutcome = "ok" | "refused" | "error" | "incomplete";
export type AgentUsage = { input: number; output: number; cacheRead: number; toolCalls: number };

/** One model turn. Production: a streamed beta Messages request; tests: a fake. */
export type ModelTurn = (
  params: Anthropic.Beta.MessageCreateParamsNonStreaming,
  onText: (delta: string) => void,
) => Promise<Anthropic.Beta.BetaMessage>;

export type ToolRunner = (name: string, input: unknown) => Promise<{ ok: true; data: unknown } | { ok: false; error: string }>;

export type AgentInput = {
  model: string;
  system: Anthropic.Beta.BetaTextBlockParam[];
  tools: Anthropic.Beta.BetaTool[];
  history: { role: "user" | "assistant"; text: string }[];
  question: string;
};

export async function runAgent(
  input: AgentInput, turn: ModelTurn, runTool: ToolRunner, label: (tool: string) => string, emit: (e: AgentEvent) => void,
): Promise<{ outcome: AgentOutcome; usage: AgentUsage }> {
  const usage: AgentUsage = { input: 0, output: 0, cacheRead: 0, toolCalls: 0 };
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    ...input.history.map((h) => ({ role: h.role, content: h.text })),
    { role: "user", content: input.question },
  ];

  for (let step = 0; step < MAX_STEPS; step++) {
    const response = await turn({
      model: input.model,
      max_tokens: 16_000,
      thinking: { type: "adaptive" },
      output_config: { effort: "medium" },
      // Refusal fallback: on a policy decline the API re-runs the request on a fallback model.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: input.system,
      tools: input.tools,
      messages,
    }, (delta) => emit({ type: "text", text: delta }));

    usage.input += response.usage.input_tokens ?? 0;
    usage.output += response.usage.output_tokens ?? 0;
    usage.cacheRead += response.usage.cache_read_input_tokens ?? 0;

    switch (response.stop_reason) {
      case "end_turn":
      case "stop_sequence":
        return { outcome: "ok", usage };
      case "refusal":
        emit({ type: "error", text: "I can't help with that question. Try asking about your sales, menu, orders or stock." });
        return { outcome: "refused", usage };
      case "max_tokens":
      case "model_context_window_exceeded":
        emit({ type: "error", text: "The answer was cut short. Try a narrower question." });
        return { outcome: "incomplete", usage };
      case "pause_turn":
        messages.push({ role: "assistant", content: response.content });
        continue;
      case "tool_use": {
        messages.push({ role: "assistant", content: response.content });
        const calls = response.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
        usage.toolCalls += calls.length;
        for (const name of new Set(calls.map((c) => c.name))) emit({ type: "status", text: label(name) });
        // Run in parallel; all results go back in ONE user message.
        const results = await Promise.all(calls.map(async (c): Promise<Anthropic.Beta.BetaToolResultBlockParam> => {
          const r = await runTool(c.name, c.input);
          return r.ok
            ? { type: "tool_result", tool_use_id: c.id, content: JSON.stringify(r.data) }
            : { type: "tool_result", tool_use_id: c.id, content: r.error, is_error: true };
        }));
        messages.push({ role: "user", content: results });
        if (response.content.some((b) => b.type === "text" && b.text.trim())) emit({ type: "text", text: "\n\n" });
        continue;
      }
      default:
        emit({ type: "error", text: "The assistant stopped unexpectedly." });
        return { outcome: "error", usage };
    }
  }
  emit({ type: "error", text: "That needed too many steps. Try a more specific question." });
  return { outcome: "incomplete", usage };
}

/** True when an API key is set. Other credential sources are deliberately not used on the server. */
export function assistantConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

export function assistantModel(): string {
  const m = process.env.ASSISTANT_MODEL?.trim();
  return m && /^[a-z0-9.-]{3,64}$/.test(m) ? m : DEFAULT_MODEL;
}

function apiBase(): string {
  // Test-only override (a local stub); production always talks to api.anthropic.com.
  const allow = process.env.NODE_ENV !== "production" || process.env.ASSISTANT_ALLOW_TEST_API === "true";
  return allow && process.env.ASSISTANT_API_BASE ? process.env.ASSISTANT_API_BASE : "https://api.anthropic.com";
}

/** Production model turn: a streamed request, resolved to the final message. */
export function anthropicTurn(): ModelTurn {
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, baseURL: apiBase(), maxRetries: 2, timeout: 90_000 });
  return async (params, onText) => {
    const stream = client.beta.messages.stream(params);
    stream.on("text", onText);
    return stream.finalMessage();
  };
}

/** Maps SDK errors to a short message for the user (details go to the log). */
export function describeApiError(err: unknown): string {
  if (err instanceof Anthropic.RateLimitError) return "The AI service is busy right now. Please try again in a minute.";
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return "The AI service is not set up correctly. Ask your administrator.";
  if (err instanceof Anthropic.BadRequestError) return "The AI service could not process that question.";
  if (err instanceof Anthropic.APIConnectionError) return "Could not reach the AI service. Please try again.";
  if (err instanceof Anthropic.APIError) return "The AI service had a problem. Please try again.";
  return "Something went wrong. Please try again.";
}
