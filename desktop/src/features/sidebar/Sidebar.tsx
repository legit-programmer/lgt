import { useLayoutEffect, useRef, useState } from "react";
import { Bookmark, ChevronDown, ChevronRight, Hash, Inbox, Moon, Plus, Power, Search, Settings, Sun } from "lucide-react";
import { isRemoteConnection, isTauri, quitWorkspace } from "../../api/client";
import type { Agent, AgentStatus, ChannelSummary } from "../../api/types";
import { AgentAvatar, PersonAvatar } from "../../components/Avatar";
import { EverythingMark } from "../../components/EverythingMark";
import { QuitPrompt } from "../../components/ClosePrompt";
import { StatusBadge } from "../../components/Status";
import { activeAgents } from "../../lib/agents";
import { plainText, plural, relativeTime } from "../../lib/format";
import { useNow } from "../../lib/useNow";
import { useUi } from "../../store/ui";
import { reportError, useWorkspace } from "../../store/workspace";
import { ProfileDialog } from "./ProfileDialog";
import { isMobile } from "../../lib/platform";

export function Sidebar({ hidden = false }: { hidden?: boolean }) {
  const agentsById = useWorkspace((s) => s.agents);
  const channels = useWorkspace((s) => s.channels);
  const statuses = useWorkspace((s) => s.statuses);
  const me = useWorkspace((s) => s.me);
  const finishedWork = useWorkspace((s) => s.finishedWork);
  const everything = useWorkspace((s) => s.everything);
  const view = useUi((s) => s.view);
  const openChannel = useUi((s) => s.openChannel);
  const navigate = useUi((s) => s.navigate);
  const setPaletteOpen = useUi((s) => s.setPaletteOpen);
  const setNewChannelOpen = useUi((s) => s.setNewChannelOpen);
  const theme = useUi((s) => s.theme);
  const toggleTheme = useUi((s) => s.toggleTheme);
  const now = useNow(30_000);
  const [editingProfile, setEditingProfile] = useState(false);
  const [quitting, setQuitting] = useState(false);

  const [askingToQuit, setAskingToQuit] = useState(false);
  // A paired workspace keeps running on its own computer, so quitting here stops nothing.
  const cutOff = isRemoteConnection() ? [] : Object.values(statuses).filter((status) => status.active_runs?.length)
    .map((status) => agentsById[status.agent_id]?.handle ?? "an agent");

  const quit = async () => {
    if (cutOff.length) {
      setAskingToQuit(true);
      return;
    }
    setQuitting(true);
    try {
      await quitWorkspace();
    } catch (error) {
      reportError(error);
      setQuitting(false);
    }
  };

  const agents = activeAgents(agentsById);
  const activeId = view.kind === "channel" ? view.channelId : null;
  const dms = agents
    .map((agent) => ({ agent, channel: agent.dm_channel_id ? channels[agent.dm_channel_id] : undefined }))
    .filter((row): row is { agent: Agent; channel: ChannelSummary } => !!row.channel && !row.channel.archived_at);
  const rooms = Object.values(channels)
    .filter((c) => c.kind === "channel" && !c.everything && !c.archived_at)
    .sort((a, b) => b.last_activity_at.localeCompare(a.last_activity_at));
  const working = agents.filter((a) => statuses[a.agent_id]?.state === "working").length;
  const displayName = me?.display_name ?? "You";

  const nav = useRef<HTMLElement>(null);
  const [roomsCollapsed, setRoomsCollapsed] = useState(false);
  const [dmsCollapsed, setDmsCollapsed] = useState(false);
  const kind = activeId ? channels[activeId]?.kind : undefined;
  const visibleRooms = roomsCollapsed ? rooms.filter((channel) => channel.channel_id === activeId) : rooms;
  const visibleDms = dmsCollapsed ? dms.filter(({ channel }) => channel.channel_id === activeId) : dms;

  // History, search and deep links can select an item inside a collapsed group.
  useLayoutEffect(() => {
    if (kind === "channel" && activeId !== everything?.channel_id) setRoomsCollapsed(false);
    if (kind === "dm") setDmsCollapsed(false);
  }, [kind, activeId, everything?.channel_id]);

  const revealed = useRef<typeof view | null>(null);
  useLayoutEffect(() => {
    if (hidden || revealed.current === view) return;
    const row = nav.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!row) return;
    row.scrollIntoView?.({ block: "nearest" });
    revealed.current = view;
  }, [view, hidden, roomsCollapsed, dmsCollapsed]);

  return (
    <aside className="sidebar" id="workspace-sidebar" hidden={hidden} aria-label="Conversations">

      <button className="sidebar-search" onClick={() => setPaletteOpen(true)}>
        <Search />
        <span>Search or jump to…</span>
        {isMobile ? null : <kbd className="fv-kbd">Ctrl K</kbd>}
      </button>

      <nav className="sidebar-scroll" aria-label="Workspace" ref={nav}>
        {everything && agents.length ? (
          <EverythingRow channel={everything.channel_id ? channels[everything.channel_id] : undefined} tasks={everything.tasks.length}
            active={view.kind === "everything" || (activeId !== null && activeId === everything.channel_id)} now={now}
            onOpen={() => (everything.channel_id ? openChannel(everything.channel_id) : navigate({ kind: "everything" }))} />
        ) : null}
        {finishedWork?.enabled ? (
          <button className={`sidebar-row${view.kind === "finished-work" ? " is-active" : ""}`}
            aria-current={view.kind === "finished-work" ? "page" : undefined}
            onClick={() => navigate({ kind: "finished-work" })}>
            <span className="channel-tile" aria-hidden="true"><Inbox /></span>
            <span className="sidebar-row-text">
              <span className="sidebar-row-top">
                <span className="sidebar-row-name">Finished work</span>
                <span className="fv-meta">{finishedWork.items.length}</span>
              </span>
              <span className="fv-sr-only">Awaiting review</span>
            </span>
          </button>
        ) : null}
        <button className={`sidebar-row${view.kind === "saved" ? " is-active" : ""}`}
          aria-current={view.kind === "saved" ? "page" : undefined} onClick={() => navigate({ kind: "saved" })}>
          <span className="channel-tile"><Bookmark /></span>
          <span className="sidebar-row-name">Saved</span>
        </button>

        <SectionHeader label="Channels" count={rooms.length} collapsed={roomsCollapsed}
          onToggle={() => setRoomsCollapsed((value) => !value)}
          action={{ label: "New channel", onClick: () => setNewChannelOpen(true) }} />
        {!roomsCollapsed && rooms.length === 0 ? (
          <p className="sidebar-empty">Put several agents in a channel to hand work between them.</p>
        ) : (
          visibleRooms.map((channel) => (
            <ChannelRow key={channel.channel_id} channel={channel} agents={agentsById}
              active={activeId === channel.channel_id} now={now} onOpen={() => openChannel(channel.channel_id)} />
          ))
        )}

        <SectionHeader label="Direct messages" count={dms.length} collapsed={dmsCollapsed}
          onToggle={() => setDmsCollapsed((value) => !value)}
          action={{ label: "New agent", onClick: () => navigate({ kind: "agent-new", returnTo: view }) }} />
        {!dmsCollapsed && dms.length === 0 ? (
          <p className="sidebar-empty">Your agents show up here. Each one gets its own private conversation.</p>
        ) : (
          visibleDms.map(({ agent, channel }) => (
            <DmRow key={agent.agent_id} agent={agent} channel={channel} status={statuses[agent.agent_id]}
              active={activeId === channel.channel_id} now={now} onOpen={() => openChannel(channel.channel_id)} />
          ))
        )}
      </nav>

      <div className="sidebar-foot">
        <button className="sidebar-foot-profile" onClick={() => setEditingProfile(true)} aria-label="Edit your display name">
          <PersonAvatar name={displayName} />
          <span className="sidebar-foot-text">
            <span className="sidebar-foot-name">{displayName}</span>
            <span className="fv-meta">
              {agents.length} {agents.length === 1 ? "agent" : "agents"} · {working} working
            </span>
          </span>
        </button>
        <ProfileDialog open={editingProfile} onOpenChange={setEditingProfile} />
        <button className="fv-icon-btn" aria-label="Settings" title="Settings" aria-pressed={view.kind === "settings"}
          onClick={() => navigate({ kind: "settings" })}><Settings /></button>
        <button className="fv-icon-btn" onClick={toggleTheme}
          aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}>
          {theme === "dark" ? <Sun /> : <Moon />}
        </button>
        {/* Mobile apps don't quit themselves; Disconnect lives in the connection dialog. */}
        {isTauri() && !isMobile ? (
          <button className="fv-icon-btn sidebar-foot-quit" disabled={quitting} onClick={() => void quit()}
            aria-label={quitting ? "Quitting Lgt" : "Quit Lgt"}
            title={isRemoteConnection() ? "Quit Lgt" : "Quit Lgt and stop background runs"}>
            <Power />
          </button>
        ) : null}
        <QuitPrompt open={askingToQuit} onOpenChange={setAskingToQuit} working={cutOff} />
      </div>
    </aside>
  );
}

function SectionHeader({ label, count, collapsed, onToggle, action }: {
  label: string;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
  action: { label: string; onClick: () => void };
}) {
  return (
    <div className="sidebar-section">
      <button className="sidebar-section-toggle fv-label" aria-expanded={!collapsed} onClick={onToggle}>
        {collapsed ? <ChevronRight /> : <ChevronDown />}
        {label} <span className="fv-meta">{count}</span>
      </button>
      <button className="fv-icon-btn fv-icon-btn--sm" aria-label={action.label} title={action.label} onClick={action.onClick}>
        <Plus />
      </button>
    </div>
  );
}

function Unread({ count }: { count: number }) {
  return count > 0 ? (
    <span className="sidebar-unread" aria-label={`${count} unread`}>{count > 99 ? "99+" : count}</span>
  ) : null;
}

/** The one pinned conversation: a raised card above the ordinary rows. */
function EverythingRow({ channel, tasks, active, now, onOpen }: {
  channel: ChannelSummary | undefined; tasks: number; active: boolean; now: number; onOpen: () => void;
}) {
  const line = !channel ? "One chat for all your channels"
    : channel.preview ? `${channel.preview.author_id === "local" ? "You: " : ""}${plainText(channel.preview.text_excerpt) || "Sent you something to review"}`
      : "Say what you need done";
  return (
    <button className={`sidebar-everything${active ? " is-active" : ""}`} onClick={onOpen} aria-current={active ? "page" : undefined}
      aria-label={`Everything${channel?.unread_count ? `, ${channel.unread_count} unread` : ""}${tasks ? `, ${plural(tasks, "task")} running` : ""}${channel ? "" : ", not set up"}`}>
      <EverythingMark size="lg" />
      <span className="sidebar-row-text">
        <span className="sidebar-row-top">
          <span className="sidebar-row-name">Everything</span>
          {channel?.unread_count ? <Unread count={channel.unread_count} />
            : <span className="fv-meta">{channel ? relativeTime(channel.last_activity_at, now) : "Set up"}</span>}
        </span>
        {tasks ? <StatusBadge state="working" label={`${plural(tasks, "task")} running`} plain />
          : <span className="sidebar-row-line">{line}</span>}
      </span>
    </button>
  );
}

interface DmRowProps {
  agent: Agent;
  channel: ChannelSummary;
  status: AgentStatus | undefined;
  active: boolean;
  now: number;
  onOpen: () => void;
}

function DmRow({ agent, channel, status, active, now, onOpen }: DmRowProps) {
  const state = status?.state ?? "idle";
  let line = channel.preview ? plainText(channel.preview.text_excerpt) : agent.description;
  if (state === "working" && status?.activity) {
    line = `${status.activity.summary}…`;
  } else if (state === "failed" && status?.last_failure) {
    const error = status.last_failure.error;
    line = error?.exit_code !== null && error?.exit_code !== undefined
      ? `Run failed · exit ${error.exit_code}`
      : `Run failed · ${error?.code ?? "error"}`;
  }
  return (
    <button className={`sidebar-row${active ? " is-active" : ""}`} onClick={onOpen} aria-current={active ? "page" : undefined}
      aria-label={`${agent.handle}, ${state.replace("_", " ")}${channel.unread_count ? `, ${channel.unread_count} unread` : ""}`}
      title={`${agent.handle} · ${relativeTime(channel.last_activity_at, now)} — ${line}`}>
      <AgentAvatar agent={agent} state={state} />
      <span className="sidebar-row-name">{agent.handle}</span>
      <StatusBadge state={state} plain />
      <Unread count={channel.unread_count} />
    </button>
  );
}

interface ChannelRowProps {
  channel: ChannelSummary;
  agents: Record<string, Agent>;
  active: boolean;
  now: number;
  onOpen: () => void;
}

function ChannelRow({ channel, agents, active, now, onOpen }: ChannelRowProps) {
  const workingIds = [...new Set(channel.active_runs.filter((r) => r.status !== "queued").map((r) => r.agent_id))];
  let line: string;
  if (workingIds.length) {
    line = `${workingIds.length} working · ${workingIds.map((id) => agents[id]?.handle ?? "agent").join(", ")}`;
  } else if (channel.preview) {
    const author = channel.preview.author_id === "local" ? "you" : channel.preview.author_id === "everything" ? "Everything" : agents[channel.preview.author_id]?.handle;
    const excerpt = plainText(channel.preview.text_excerpt);
    line = author ? `${author}: ${excerpt}` : excerpt;
  } else {
    line = "No messages yet";
  }
  const fresh = !channel.preview && now - new Date(channel.created_at).getTime() < 3_600_000;
  return (
    <button className={`sidebar-row${active ? " is-active" : ""}`} onClick={onOpen} aria-current={active ? "page" : undefined}
      aria-label={`#${channel.name}${channel.unread_count ? `, ${channel.unread_count} unread` : ""}${workingIds.length ? `, ${line}` : ""}`}
      title={`#${channel.name} — ${line}`}>
      <span className="channel-tile" aria-hidden="true"><Hash /></span>
      <span className="sidebar-row-text">
        {/* One line in every state, so opening a channel never moves the rows below it; the last message is in the tooltip. */}
        <span className="sidebar-row-top">
          <span className="sidebar-row-name channel-name">{channel.name}</span>
          {workingIds.length ? <StatusBadge state="working" label={workingIds.length > 1 ? `${workingIds.length} working` : undefined} plain /> : null}
          {channel.unread_count > 0 ? <Unread count={channel.unread_count} />
            : workingIds.length ? null : <span className="fv-meta">{fresh ? "new" : relativeTime(channel.last_activity_at, now)}</span>}
        </span>
      </span>
    </button>
  );
}
