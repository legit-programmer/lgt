import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ChevronDown, Clock, Hash, Link2Off, MoreHorizontal, PanelRight, RefreshCw, Settings2, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { api } from "../../api/client";
import type { EverythingChannel, EverythingState } from "../../api/types";
import { Markdown } from "../../components/Markdown";
import { AddMenu, Select, agentOption } from "../../components/Select";
import { StatusBadge } from "../../components/Status";
import { activeAgents } from "../../lib/agents";
import { relativeTime } from "../../lib/format";
import { useNow } from "../../lib/useNow";
import { useUi } from "../../store/ui";
import { reportError, useWorkspace } from "../../store/workspace";
import { RepeatingWork } from "./RepeatingWork";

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
  const navigate = useUi((s) => s.navigate);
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
        <AddMenu label={available.length ? "Connect a channel" : "Every channel is connected"} disabled={connect.busy || !available.length}
          options={available.map((channel) => ({ value: channel.channel_id, label: channel.name, icon: <Hash /> }))}
          onAdd={(id) => void connect.run(() => api.connectEverything(id))} />

        {state.schedules ? (
          <section className="detail-section" aria-labelledby="everything-repeating">
            <h3 className="fv-label" id="everything-repeating">Repeating work</h3>
            <RepeatingWork schedules={state.schedules} />
          </section>
        ) : null}

        <section className="detail-section" aria-label="Who answers">
          <div className="fv-field">
            <label htmlFor="everything-agent">Agent</label>
            <Select id="everything-agent" label="Agent" value={state.agent_id ?? ""} placeholder="Choose an agent" disabled={settings.busy}
              options={agents.map(agentOption)} onChange={(agent_id) => void settings.run(() => api.updateEverything({ agent_id }))} />
            <span className="fv-hint">It only chats and delegates here; it never edits files.</span>
          </div>
          <form className="fv-field" onSubmit={saveAlias}>
            <label htmlFor="everything-alias">Alias</label>
            <div className="path-row">
              <input id="everything-alias" className="fv-input" value={alias} onChange={(event) => setAlias(event.target.value.replace(/^@/, ""))} />
              <button className="fv-btn" disabled={settings.busy || alias === state.alias || !ALIAS.test(alias)}>Save</button>
            </div>
            <span className="fv-hint">Write @{state.alias} in any channel or DM to reach Everything. It replies here.</span>
          </form>
          <button type="button" className="fv-btn everything-more-settings" onClick={() => navigate({ kind: "settings", section: "everything" })}>
            <Settings2 /> Backend, model and check-ups
          </button>
        </section>
      </div>
    </aside>
  );
}

/** Whether a clamped element hides some of its text. Only measured while it is clamped. */
function useClipped(clamped: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !clamped) return;
    const measure = () => setClipped(element.scrollHeight > element.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [clamped]);
  return { ref, clipped };
}

/** A quiet row: what the channel is for, with the full summary one press away. */
function ConnectedChannel({ item, name, onOpen }: { item: EverythingChannel; name: string; onOpen: () => void }) {
  const now = useNow(30_000);
  const agents = useWorkspace((s) => s.agents);
  const handles = useMemo(() => new Set(Object.values(agents).map((agent) => agent.handle)), [agents]);
  const { busy, run } = useAction();
  const [open, setOpen] = useState(false);
  const { ref, clipped } = useClipped(!open);
  const textId = useId();
  const refresh = () => void run(() => api.summarizeForEverything(item.channel_id));
  const summarizing = item.summary_status === "pending" || item.summary_status === "running";
  const full = [item.purpose, item.summary].filter(Boolean).join("\n\n");
  // A summary opens with a sentence on what the channel is for; a purpose given at creation says the same.
  const lead = full.split(/\n\s*\n/, 1)[0];
  return (
    <li className="everything-channel">
      <div className="everything-channel-head">
        <button className="everything-channel-name" onClick={onOpen}><Hash /> <span>{name}</span></button>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button className="fv-icon-btn fv-icon-btn--sm" aria-label={`Actions for ${name}`} disabled={busy}><MoreHorizontal /></button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="fv-menu fv-glass fv-touch-menu" align="end" sideOffset={6} collisionPadding={8}>
              <DropdownMenu.Item className="fv-menu-item" onSelect={onOpen}><PanelRight /> Open channel</DropdownMenu.Item>
              <DropdownMenu.Item className="fv-menu-item" disabled={summarizing} onSelect={refresh}><RefreshCw /> Update summary</DropdownMenu.Item>
              <DropdownMenu.Separator className="fv-menu-sep" />
              <DropdownMenu.Item className="fv-menu-item" onSelect={() => void run(() => api.disconnectEverything(item.channel_id))}><Link2Off /> Disconnect</DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
      {full ? (
        <div ref={ref} id={textId} className={`everything-summary${open ? "" : " is-clamped"}`}>
          <Markdown text={open ? full : lead} handles={handles} agents={agents} />
        </div>
      ) : null}
      <div className="everything-channel-foot">
        {full !== lead || clipped || open ? (
          <button className="everything-summary-toggle" aria-expanded={open} aria-controls={textId}
            aria-label={`${open ? "Hide" : "Show"} the summary of ${name}`} onClick={() => setOpen(!open)}>
            {open ? "Show less" : "Show summary"} <ChevronDown />
          </button>
        ) : null}
        {item.summary_status === "running" ? <StatusBadge state="working" label="Summarizing" plain />
          : item.summary_status === "pending" ? <span className="fv-status fv-status--queued fv-status--plain"><Clock /> Summary queued</span>
            : item.summary_status === "failed" ? <StatusBadge state="failed" label="Summary failed" plain />
              : <span className="fv-meta">{item.summary ? `Updated ${relativeTime(item.summary_updated_at, now)}` : "Nothing to summarize yet"}</span>}
      </div>
      {item.summary_status === "failed" ? (
        <div className="everything-channel-error">
          {item.summary_error ? <span className="fv-error-text">{item.summary_error}</span> : null}
          <button className="fv-btn fv-btn--sm" disabled={busy} onClick={refresh}><RefreshCw /> Try again</button>
        </div>
      ) : null}
    </li>
  );
}
