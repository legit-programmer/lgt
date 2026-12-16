import { ArrowUpRight, Check, CircleCheck, Inbox, Square, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { api } from "../../api/client";
import type { FinishedWorkItem } from "../../api/types";
import { TopBarSlot } from "../../components/TopBar";
import { useUi } from "../../store/ui";
import { reportError, useWorkspace } from "../../store/workspace";
import "./FinishedWorkScreen.css";

const OUTCOMES = {
  completed: { label: "Completed", tone: "fv-chip--success", Icon: CircleCheck },
  failed: { label: "Failed", tone: "fv-chip--failed", Icon: TriangleAlert },
  cancelled: { label: "Cancelled", tone: "", Icon: Square },
} as const;

export function FinishedWorkScreen() {
  const state = useWorkspace((s) => s.finishedWork);
  const navigate = useUi((s) => s.navigate);

  return (
    <div className="form-screen fv-pane-glass">
      <TopBarSlot target="title"><h1 className="topbar-heading">Finished work</h1></TopBarSlot>
      <div className="form-scroll fv-finished-work">
        {!state ? <p className="fv-meta" role="status">Loading Finished work…</p> : !state.enabled ? (
          <div className="fv-finished-empty">
            <Inbox />
            <p>Finished work is turned off.</p>
            <button type="button" className="fv-btn" onClick={() => navigate({ kind: "settings", section: "finished-work" })}>
              Open settings
            </button>
          </div>
        ) : (
          <>
            <div className="fv-finished-heading">
              <h2>Awaiting review <span className="fv-meta">{state.items.length}</span></h2>
              <p className="fv-hint">Finished runs you started, from all open conversations.</p>
            </div>
            {state.items.length === 0 ? (
              <div className="fv-finished-empty" role="status"><CircleCheck /><p>You're all caught up.</p></div>
            ) : (
              <ul className="fv-finished-list" aria-label="Runs awaiting review">
                {state.items.map((item) => <FinishedWorkRow key={item.run_id} item={item} />)}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function FinishedWorkRow({ item }: { item: FinishedWorkItem }) {
  const openChannel = useUi((s) => s.openChannel);
  const [saving, setSaving] = useState(false);
  const { label, tone, Icon } = OUTCOMES[item.status];
  const review = async () => {
    setSaving(true);
    try {
      // The server broadcasts the replacement snapshot; do not remove optimistically.
      await api.reviewFinishedWork(item.run_id);
    } catch (error) {
      reportError(error);
    } finally {
      setSaving(false);
    }
  };
  const conversation = item.channel_kind === "dm" ? `DM · ${item.channel_name}` : `#${item.channel_name}`;
  const result = item.status === "failed" ? "Open failure" : item.status === "cancelled" ? "Open cancellation"
    : item.has_reply ? "Open reply" : "Open conversation";

  return (
    <li className="fv-finished-row">
      <div className="fv-finished-info">
        <span className="fv-name">{conversation}</span>
        <span className="fv-meta">@{item.agent_handle} · <time dateTime={item.ended_at}>
          {new Date(item.ended_at).toLocaleString()}
        </time></span>
        <span className={`fv-chip ${tone}`}><Icon /> {label}</span>
      </div>
      <div className="fv-finished-actions">
        <button className="fv-btn fv-btn--sm" type="button"
          onClick={() => openChannel(item.channel_id, item.anchor_seq)}><ArrowUpRight /> {result}</button>
        <button className="fv-btn fv-btn--ghost fv-btn--sm" type="button"
          disabled={saving} onClick={() => void review()}><Check /> Mark reviewed</button>
      </div>
    </li>
  );
}
