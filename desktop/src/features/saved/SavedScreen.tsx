import { ArrowRight, BookmarkMinus } from "lucide-react";
import { useState } from "react";
import { api } from "../../api/client";
import type { SavedMessage } from "../../api/types";
import { TopBarSlot } from "../../components/TopBar";
import { authorName } from "../../lib/agents";
import { plainText } from "../../lib/format";
import { useUi } from "../../store/ui";
import { reportError, useWorkspace } from "../../store/workspace";
import "./SavedScreen.css";

export function SavedScreen() {
  const items = useWorkspace((s) => s.savedMessages);
  return (
    <div className="form-screen fv-pane-glass">
      <TopBarSlot target="title"><h1 className="topbar-heading">Saved</h1></TopBarSlot>
      <div className="form-scroll">
        <section className="fv-saved" aria-label="Saved messages">
          <p className="settings-lede">Messages you keep for later, synced across your workspace devices.</p>
          {items === null ? <p className="fv-meta" role="status">Waiting for workspace connection…</p>
            : items.length === 0 ? <p className="fv-saved-empty">No saved messages yet. Use Save on any message to keep it here.</p>
            : <ul className="fv-saved-list">
              {items.map((item) => <SavedRow key={`${item.channel_id}:${item.seq}`} item={item} />)}
            </ul>}
        </section>
      </div>
    </div>
  );
}

function SavedRow({ item }: { item: SavedMessage }) {
  const openChannel = useUi((s) => s.openChannel);
  const alias = useWorkspace((s) => s.everything?.alias);
  const [busy, setBusy] = useState(false);
  const unsave = async () => {
    setBusy(true);
    try {
      await api.unsaveMessage(item.channel_id, item.seq);
    } catch (error) {
      reportError(error);
    } finally {
      setBusy(false);
    }
  };
  const channel = item.channel_kind === "dm" ? item.channel_name : `#${item.channel_name}`;
  return (
    <li className="fv-saved-row">
      <button type="button" className="fv-saved-jump" onClick={() => openChannel(item.channel_id, item.seq)}
        aria-label={`Jump to message #${item.seq} in ${channel}`}>
        <span className="fv-saved-meta"><span className="fv-name">{authorName(item.author_name, alias)}</span>
          <span className="fv-meta">{channel}{item.archived_at ? " · archived" : ""} · #{item.seq}</span>
        </span>
        <span className="fv-saved-excerpt">{plainText(item.text_excerpt) || "Attachment or empty message"}</span>
        <span className="fv-meta fv-saved-open">Jump to message <ArrowRight /></span>
      </button>
      <button type="button" className="fv-icon-btn" aria-label={`Unsave message #${item.seq} in ${channel}`}
        title="Unsave" disabled={busy} onClick={() => void unsave()}><BookmarkMinus /></button>
    </li>
  );
}
