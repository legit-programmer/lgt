import { Bookmark, BookmarkCheck } from "lucide-react";
import { useState } from "react";
import { api } from "../../api/client";
import { reportError, useWorkspace } from "../../store/workspace";

/** Both timeline and thread messages use the server's owner bookmark state. */
export function SaveMessageButton({ channelId, seq }: { channelId: string; seq: number }) {
  const saved = useWorkspace((s) => s.savedMessages == null ? null
    : s.savedMessages.some((item) => item.channel_id === channelId && item.seq === seq));
  const [busy, setBusy] = useState(false);
  if (saved === null) return null;
  const toggle = async () => {
    setBusy(true);
    try {
      if (saved) await api.unsaveMessage(channelId, seq);
      else await api.saveMessage(channelId, seq);
    } catch (error) {
      reportError(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className="fv-btn fv-btn--ghost fv-btn--sm" aria-pressed={saved}
      aria-label={`${saved ? "Unsave" : "Save"} message #${seq}`} title={saved ? "Unsave" : "Save"} disabled={busy} onClick={() => void toggle()}>
      {saved ? <BookmarkCheck /> : <Bookmark />} <span className="action-label">{saved ? "Unsave" : "Save"}</span>
    </button>
  );
}
