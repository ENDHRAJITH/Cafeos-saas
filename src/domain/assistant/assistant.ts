/**
 * Pure helpers for the AI assistant: input validation for its tools and the
 * shaping of tool results (money in rupees, phones masked, lists capped) so the
 * model never does paise arithmetic and never sees a full phone number.
 */
import { z } from "zod";

export const MAX_QUESTION = 1_000;
export const MAX_HISTORY_TURNS = 10;
export const MAX_HISTORY_CHARS = 4_000;
export const MAX_LIST = 30;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

export const ReportInput = z.object({
  kind: z.enum(["sales", "items", "hours", "staff", "profit"]),
  from: isoDate,
  to: isoDate,
  branch_id: z.string().uuid().nullable(),
}).strict();

export const OrdersInput = z.object({
  status: z.enum(["pending_payment", "confirmed", "preparing", "ready", "completed", "cancelled"]).nullable(),
  from: isoDate,
  to: isoDate,
  limit: z.number().int().min(1).max(MAX_LIST),
}).strict();

export const EmptyInput = z.object({}).strict();

export const MenuInput = z.object({ only_unavailable: z.boolean() }).strict();

export const CustomersInput = z.object({
  sort: z.enum(["top_spenders", "recent", "lapsed"]),
  limit: z.number().int().min(1).max(MAX_LIST),
}).strict();

/** One prior turn sent by the browser (plain text only). */
export const HistoryTurn = z.object({
  role: z.enum(["user", "assistant"]),
  text: z.string().min(1).max(MAX_HISTORY_CHARS),
}).strict();

export const AskBody = z.object({
  question: z.string().trim().min(2).max(MAX_QUESTION),
  history: z.array(HistoryTurn).max(MAX_HISTORY_TURNS * 2).default([]),
}).strict();

/** Keeps the last turns and makes the list start with a user turn and alternate. */
export function normaliseHistory(turns: z.infer<typeof HistoryTurn>[]): z.infer<typeof HistoryTurn>[] {
  const out: z.infer<typeof HistoryTurn>[] = [];
  for (const t of turns.slice(-MAX_HISTORY_TURNS * 2)) {
    if (out.length === 0 && t.role !== "user") continue;
    if (out.length > 0 && out[out.length - 1].role === t.role) out[out.length - 1] = t;
    else out.push(t);
  }
  if (out.length > 0 && out[out.length - 1].role === "user") out.pop(); // the new question is the next user turn
  return out;
}

/** "9876543210" → "••••••3210". */
export function maskPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  return digits.length <= 4 ? "••••" : `••••••${digits.slice(-4)}`;
}

/**
 * Renames every `*_minor` key to `*_rupees` (value / 100), drops keys the model
 * must not see, caps arrays. Pure and recursive.
 */
export function shapeForModel(value: unknown, depth = 0): unknown {
  if (depth > 8) return null;
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_LIST).map((v) => shapeForModel(v, depth + 1));
    return value.length > MAX_LIST ? [...items, { note: `${value.length - MAX_LIST} more not shown` }] : items;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/(^|_)(phone|email|idempotency_key|user_id|signature)$/.test(k)) continue;
      if (k.endsWith("_minor") && (typeof v === "number" || (typeof v === "string" && /^-?\d+$/.test(v)))) {
        out[`${k.slice(0, -"_minor".length)}_rupees`] = Number(v) / 100;
      } else {
        out[k] = shapeForModel(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

/** Days between two ISO dates, inclusive; NaN when invalid. */
export function spanDays(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
}

/** Turns zod issues into one short line for an `is_error` tool result. */
export function inputProblem(err: z.ZodError): string {
  return err.issues.slice(0, 3).map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
}
