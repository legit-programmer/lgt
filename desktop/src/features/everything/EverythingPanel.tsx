import { Clock, Hash, Link2Off, RefreshCw, X } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "../../api/client";
import type { EverythingChannel, EverythingState } from "../../api/types";
import { Collapsible } from "../../components/Collapsible";
import { StatusBadge } from "../../components/Status";
import { activeAgents } from "../../lib/agents";
import { relativeTime } from "../../lib/format";
import { useNow } from "../../lib/useNow";
import { useUi } from "../../store/ui";
import { reportError, useWorkspace } from "../../store/workspace";

/** Letters, digits, - and _, as agent handles allow (the server checks again). */
export const ALIAS = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,31}$/;

/** Run a server action and keep its button busy until it settles. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      reportError(error);
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

/** Everything's side panel: the channels it can use, and who answers under which name. */
export function EverythingPanel({ state, onOpenChannel }: { state: EverythingState; onOpenChannel: (channelId: string) => void }) {
  const agents = activeAgents(useWorkspace((s) => s.agents));
  const channels = useWorkspace((s) => s.channels);
  const setDetailOpen = useUi((s) => s.setDetailOpen);
  const connect = useAction();
  const settings = useAction();
  const [alias, setAlias] = useState(state.alias);
  useEffect(() => setAlias(state.alias), [state.alias]);
  const connected = new Set(state.channels.map((item) => item.channel_id));
  const available = Object.values(channels)
    .filter((channel) => channel.kind === "channel" && !channel.everything && !channel.archived_at && !connected.has(channel.channel_id))
    .sort((a, b) => a.name.localeCompare(b.name));
  const saveAlias = (event: FormEvent) => {
    event.preventDefault();
    void settings.run(() => api.updateEverything({ alias }));
  };

  return (
    <aside className="detail" aria-label="Everything settings">
      <div className="detail-head">
        <h2 className="detail-title">Connected channels</h2>
        <button className="fv-icon-btn" aria-label="Close panel" onClick={() => setDetailOpen(false)}><X /></button>
      </div>
      <div className="detail-body">
        <p className="fv-hint">Everything reads a short summary of each channel here, and can hand work only to these.</p>
        {state.channels.length ? (
          <ul className="everything-channels">
            {state.channels.map((item) => (
              <ConnectedChannel key={item.channel_id} item={item} name={channels[item.channel_id]?.name ?? "channel"}
                onOpen={() => onOpenChannel(item.channel_id)} />
            ))}
          </ul>
        ) : <p className="detail-empty fv-meta">No channels yet. Connect one so Everything can hand work to it.</p>}
        <select className="fv-select" aria-label="Connect a channel" value="" disabled={connect.busy || !available.length}
          onChange={(event) => { const id = event.target.value; void connect.run(() => api.connectEverything(id)); }}>
          <option value="">{available.length ? "Connect a channel…" : "Every channel is connected"}</option>
          {available.map((channel) => <option key={channel.channel_id} value={channel.channel_id}>#{channel.name}</option>)}
        </select>

        <section className="detail-section" aria-label="Who answers">
          <div className="fv-field">
            <label htmlFor="everything-agent">Agent</label>
            <select id="everything-agent" className="fv-select" value={state.agent_id ?? ""} disabled={settings.busy}
              onChange={(event) => { const agent_id = event.target.value; void settings.run(() => api.updateEverything({ agent_id })); }}>
              {state.agent_id && agents.some((agent) => agent.agent_id === state.agent_id) ? null : <option value={state.agent_id ?? ""}>Choose an agent</option>}
              {agents.map((agent) => <option key={agent.agent_id} value={agent.agent_id}>{agent.handle}</option>)}
            </select>
            <span className="fv-hint">Lends its CLI and model. It only chats and delegates here; it never edits files.</span>
          </div>
          <form className="fv-field" onSubmit={saveAlias}>
            <label htmlFor="everything-alias">Alias</label>
            <div className="path-row">
              <input id="everything-alias" className="fv-input" value={alias} onChange={(event) => setAlias(event.target.value.replace(/^@/, ""))} />
              <button className="fv-btn" disabled={settings.busy || alias === state.alias || !ALIAS.test(alias)}>Save</button>
            </div>
            <span className="fv-hint">Write @{state.alias} in any channel or DM to reach Everything. It replies here.</span>
          </form>
        </section>
      </div>
    </aside>
  );
}

function ConnectedChannel({ item, name, onOpen }: { item: EverythingChannel; name: string; onOpen: () => void }) {
  const now = useNow(30_000);
  const { busy, run } = useAction();
  const summarizing = item.summary_status === "pending" || item.summary_status === "running";
  return (
    <li className="everything-channel">
      <div className="everything-channel-head">
        <button className="everything-channel-name" onClick={onOpen}><Hash /> <span>{name}</span></button>
        <button className="fv-icon-btn fv-icon-btn--sm" aria-label={`Update the summary of ${name}`} title="Update summary"
          disabled={busy || summarizing} onClick={() => void run(() => api.summarizeForEverything(item.channel_id))}><RefreshCw /></button>
        <button className="fv-icon-btn fv-icon-btn--sm" aria-label={`Disconnect ${name}`} title="Disconnect"
          disabled={busy} onClick={() => void run(() => api.disconnectEverything(item.channel_id))}><Link2Off /></button>
      </div>
      {item.purpose ? <p className="everything-purpose">{item.purpose}</p> : null}
      {item.summary ? <div className="everything-summary"><Collapsible>{item.summary}</Collapsible></div> : null}
      {item.summary_status === "running" ? <StatusBadge state="working" label="Summarizing" plain />
        : item.summary_status === "pending" ? <span className="fv-status fv-status--queued fv-status--plain"><Clock /> Summary queued</span>
          : item.summary_status === "failed" ? <>
            <StatusBadge state="failed" label="Summary failed" plain />
            {item.summary_error ? <span className="fv-error-text">{item.summary_error}</span> : null}
          </> : <span className="fv-meta">{item.summary ? `Summarized ${relativeTime(item.summary_updated_at, now)}` : "Nothing to summarize yet"}</span>}
    </li>
  );
}
