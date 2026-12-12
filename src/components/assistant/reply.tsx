import { Fragment } from "react";
import { parseReply, type Inline } from "@/domain/assistant/markdown";

function Text({ parts }: { parts: Inline[] }) {
  return <>{parts.map((p, i) => (p.bold ? <strong key={i} className="font-semibold text-ink-900">{p.text}</strong> : <Fragment key={i}>{p.text}</Fragment>))}</>;
}

/** Renders an assistant reply as React text nodes (no HTML injection). */
export function Reply({ text }: { text: string }) {
  return (
    <div className="space-y-2.5 text-sm leading-relaxed text-ink-800">
      {parseReply(text).map((b, i) => {
        switch (b.kind) {
          case "p": return <p key={i}><Text parts={b.inline} /></p>;
          case "h": return <p key={i} className="font-semibold text-ink-900"><Text parts={b.inline} /></p>;
          case "ul": return <ul key={i} className="list-disc space-y-1 pl-5">{b.items.map((it, j) => <li key={j}><Text parts={it} /></li>)}</ul>;
          case "ol": return <ol key={i} className="list-decimal space-y-1 pl-5">{b.items.map((it, j) => <li key={j}><Text parts={it} /></li>)}</ol>;
          case "table": return (
            <div key={i} className="overflow-x-auto rounded-lg border border-ink-100">
              <table className="w-full text-left text-xs">
                <thead className="bg-ink-50 text-ink-600"><tr>{b.head.map((c, j) => <th key={j} className="px-3 py-2 font-medium"><Text parts={c} /></th>)}</tr></thead>
                <tbody className="divide-y divide-ink-100">{b.rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k} className="px-3 py-1.5 tabular-nums"><Text parts={c} /></td>)}</tr>)}</tbody>
              </table>
            </div>
          );
        }
      })}
    </div>
  );
}
