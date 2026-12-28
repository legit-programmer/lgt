import type { ReplyQuote, ReplyRequest } from "../../api/types";
import { authorName } from "../../lib/agents";
import { useWorkspace } from "../../store/workspace";

export interface ReplyDraft extends ReplyRequest {
  quote: ReplyQuote;
}

export function ReplyQuoteView({ quote, displayName }: { quote: ReplyQuote; displayName: string }) {
  const alias = useWorkspace((s) => s.everything?.alias);
  return (
    <blockquote className="fv-reply-quote">
      <span className="fv-meta">Replying to {quote.author_kind === "human" ? displayName : authorName(quote.author_handle, alias)} · #{quote.seq}{quote.selected ? " · selected text" : ""}</span>
      <div className="fv-reply-text">{quote.text || "(No message text)"}</div>
    </blockquote>
  );
}
