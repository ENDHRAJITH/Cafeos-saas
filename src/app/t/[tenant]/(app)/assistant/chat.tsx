"use client";

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ArrowUp, LoaderCircle, RotateCcw, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Reply } from "@/components/assistant/reply";
import { cn } from "@/lib/utils";

type Turn = { role: "user" | "assistant"; text: string; status?: string; error?: string; pending?: boolean };

const MAX_TURNS = 20;

/** Chat with the assistant. Streams the answer from /assistant/ask (NDJSON). */
export function AssistantChat({ slug, suggestions }: { slug: string; suggestions: string[] }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [turns]);
  useEffect(() => () => abortRef.current?.abort(), []);

  const patchLast = (fn: (t: Turn) => Turn) => setTurns((ts) => ts.map((t, i) => (i === ts.length - 1 ? fn(t) : t)));

  async function ask(question: string) {
    const q = question.trim();
    if (!q || busy) return;
    // Only finished, successful turns go back as history (plain text).
    const history = turns.filter((t) => !t.error && !t.pending && t.text.trim()).slice(-MAX_TURNS).map(({ role, text }) => ({ role, text }));
    setTurns((ts) => [...ts, { role: "user", text: q }, { role: "assistant", text: "", status: "Thinking", pending: true }]);
    setInput("");
    setBusy(true);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const res = await fetch(`/t/${slug}/assistant/ask`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: q, history }), signal: ctrl.signal,
      });
      if (!res.ok || !res.body) {
        const msg = await res.json().then((j: { error?: string }) => j.error).catch(() => null);
        patchLast((t) => ({ ...t, pending: false, status: undefined, error: msg ?? "The assistant is not available right now." }));
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (!line.trim()) continue;
          let e: { type: string; text?: string };
          try { e = JSON.parse(line); } catch { continue; }
          if (e.type === "text" && e.text) patchLast((t) => ({ ...t, text: t.text + e.text, status: undefined }));
          else if (e.type === "status" && e.text) patchLast((t) => ({ ...t, status: e.text }));
          else if (e.type === "error" && e.text) patchLast((t) => ({ ...t, error: e.text }));
          else if (e.type === "done") patchLast((t) => ({ ...t, pending: false, status: undefined }));
        }
      }
      patchLast((t) => ({ ...t, pending: false, status: undefined }));
    } catch (err) {
      if ((err as Error).name !== "AbortError") patchLast((t) => ({ ...t, pending: false, status: undefined, error: "Connection lost. Please try again." }));
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  }

  const submit = (e: FormEvent) => { e.preventDefault(); void ask(input); };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void ask(input); }
  };

  return (
    <div className="flex min-h-[60vh] flex-col rounded-2xl border border-ink-100 bg-surface shadow-sm">
      <div className="flex-1 space-y-5 overflow-y-auto p-4 sm:p-6" aria-live="polite" aria-busy={busy}>
        {turns.length === 0 ? (
          <div className="mx-auto max-w-xl py-8 text-center">
            <span className="mx-auto mb-4 grid size-12 place-items-center rounded-2xl bg-brand-50 text-brand-700"><Sparkles className="size-6" aria-hidden /></span>
            <h2 className="text-lg font-semibold text-ink-900">Ask about your business</h2>
            <p className="mt-1 text-sm text-ink-500">Answers come from your own orders, menu, stock and reports. You can ask in English, Tamil or Tanglish.</p>
            <div className="mt-6 grid gap-2 sm:grid-cols-2">
              {suggestions.map((s) => (
                <button key={s} type="button" onClick={() => void ask(s)}
                  className="rounded-xl border border-ink-100 bg-cream-50 px-4 py-3 text-left text-sm text-ink-700 transition hover:border-brand-200 hover:bg-brand-50 focus-visible:outline-2 focus-visible:outline-brand-600">
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : turns.map((t, i) => (
          <div key={i} className={cn("flex", t.role === "user" ? "justify-end" : "justify-start")}>
            {t.role === "user" ? (
              <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-primary px-4 py-2.5 text-sm text-white">{t.text}</p>
            ) : (
              <div className="flex max-w-[92%] gap-3">
                <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-brand-50 text-brand-700"><Sparkles className="size-3.5" aria-hidden /></span>
                <div className="min-w-0 space-y-2">
                  {t.text && <Reply text={t.text} />}
                  {t.status && (
                    <p className="flex items-center gap-2 text-sm text-ink-500"><LoaderCircle className="size-4 animate-spin" aria-hidden />{t.status}…</p>
                  )}
                  {t.error && <p className="rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger-700" role="alert">{t.error}</p>}
                </div>
              </div>
            )}
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <form onSubmit={submit} className="border-t border-ink-100 p-3 sm:p-4">
        <div className="flex items-end gap-2 rounded-xl border border-ink-200 bg-surface px-3 py-2 focus-within:border-brand-500 focus-within:ring-2 focus-within:ring-brand-100">
          <label htmlFor="assistant-q" className="sr-only">Your question</label>
          <textarea id="assistant-q" value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={onKey} rows={1} maxLength={1000}
            placeholder="e.g. Which items sold best this week?" disabled={busy}
            className="max-h-40 min-h-9 flex-1 resize-none bg-transparent py-1.5 text-sm outline-none placeholder:text-ink-400 disabled:opacity-60" />
          {turns.length > 0 && !busy && (
            <Button variant="ghost" size="icon" onClick={() => setTurns([])} aria-label="New conversation" title="New conversation"><RotateCcw /></Button>
          )}
          <Button type="submit" size="icon" disabled={busy || input.trim().length < 2} aria-label="Ask">
            {busy ? <LoaderCircle className="animate-spin" /> : <ArrowUp />}
          </Button>
        </div>
        <p className="mt-2 px-1 text-xs text-ink-400">The assistant can only read your data. It can make mistakes; check important figures in Reports.</p>
      </form>
    </div>
  );
}
