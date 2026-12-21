import { ArtefactsTab } from "./ArtefactsTab";
import { AgentInference } from "../../components/AgentInference";
import { ProviderLogo } from "../../components/ProviderLogo";
import * as Dialog from "@radix-ui/react-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as Popover from "@radix-ui/react-popover";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Bot, ChevronDown, ChevronUp, History, MoreHorizontal, Pencil, PlusCircle, RefreshCw, Square, UserMinus, X } from "lucide-react";
import { useState } from "react";
import { api } from "../../api/client";
import type { Agent, ChannelSummary, ContextStats, HarnessLimits, LimitWindow, Run } from "../../api/types";
import { AgentAvatar } from "../../components/Avatar";
import { StatusBadge } from "../../components/Status";
import { activeAgents, cliTitle, hueStyle } from "../../lib/agents";
import { clockTime, dayTime, duration, plural, relativeTime, shortPath, tokens } from "../../lib/format";
import { useUi } from "../../store/ui";
import { contextKey, reportError, useWorkspace } from "../../store/workspace";

export function DetailPanel({ channel, members, onArtefactAttached }: {
  channel: ChannelSummary; members: Agent[]; onArtefactAttached?: () => void;
}) {
  const tab = useUi((s) => s.detailTab);
  const setTab = useUi((s) => s.setDetailTab);
  const setOpen = useUi((s) => s.setDetailOpen);
  return (
    <aside className={`detail${tab === "artefacts" ? " detail--artefacts" : ""}`} aria-label="Channel details">
      <div className="detail-head">
        <div className="fv-tabs" role="tablist" aria-label="Channel details" onKeyDown={(event) => {
          if (event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
          const tabs = Array.from(event.currentTarget.querySelectorAll("button"));
          const next = tabs.indexOf(event.target as HTMLButtonElement) + (event.key === "ArrowRight" ? 1 : -1);
          const target = tabs[(next + tabs.length) % tabs.length];
          event.preventDefault();
          event.stopPropagation();
          target.focus();
          target.click();
        }}>
          <button role="tab" aria-selected={tab === "agents"} tabIndex={tab === "agents" ? 0 : -1} onClick={() => setTab("agents")}>Agents</button>
          <button role="tab" aria-selected={tab === "artefacts"} tabIndex={tab === "artefacts" ? 0 : -1} onClick={() => setTab("artefacts")}>Artefacts</button>
          <button role="tab" aria-selected={tab === "run"} tabIndex={tab === "run" ? 0 : -1} onClick={() => setTab("run")}>Runs</button>
        </div>
        <button className="fv-icon-btn" aria-label="Close panel" onClick={() => setOpen(false)}><X /></button>
      </div>
      {tab === "artefacts" ? <ArtefactsTab key={`${channel.channel_id}:${channel.cwd}`} channel={channel} onAttached={onArtefactAttached} />
        : tab === "agents" ? <AgentsTab channel={channel} members={members} /> : <RunTab channel={channel} members={members} />}
    </aside>
  );
}

// Agents tab -------------------------------------------------------------------

function AgentsTab({ channel, members }: { channel: ChannelSummary; members: Agent[] }) {
  return (
    <div className="detail-body">
      <div className="detail-section-head">
        <h2 className="detail-title">{members.length ? plural(members.length, "agent") : "No agents yet"}</h2>
        <AddAgentButton channel={channel} members={members} />
      </div>
      {members.length ? (
        <ul className="agent-roster" aria-label="Channel agents">
          {members.map((agent) => <AgentRow key={agent.agent_id} agent={agent} channel={channel} />)}
        </ul>
      ) : null}
      <ChannelFacts channel={channel} members={members} />
    </div>
  );
}

/** How this channel routes and where its agents work: the server's channel state. */
function ChannelFacts({ channel, members }: { channel: ChannelSummary; members: Agent[] }) {
  const primary = members.find((agent) => agent.agent_id === channel.primary_agent_id);
  return (
    <section className="detail-section" aria-label="Channel settings">
      <h2 className="detail-title">Channel</h2>
      <dl className="run-facts channel-facts">
        <dt>Primary</dt>
        <dd>{primary ? <span className="fv-name" style={hueStyle(primary)}>{primary.handle}</span> : "Not chosen"}</dd>
        <dt>Handoffs</dt>
        <dd>{channel.allow_handoff ? "Allowed" : "Off"}</dd>
        <dt>Folder</dt>
        <dd className="channel-facts-path" title={channel.cwd}>
          {channel.cwd_managed ? <span className="channel-facts-note">Managed by Lgt</span> : null}
          <span className="fv-mono">{shortPath(channel.cwd)}</span>
        </dd>
      </dl>
    </section>
  );
}

function AddAgentButton({ channel, members }: { channel: ChannelSummary; members: Agent[] }) {
  const agents = useWorkspace((s) => s.agents);
  const navigate = useUi((s) => s.navigate);
  const view = useUi((s) => s.view);
  const [open, setOpen] = useState(false);
  const memberIds = new Set(members.map((a) => a.agent_id));
  const candidates = activeAgents(agents).filter((a) => !memberIds.has(a.agent_id));
  const add = async (agent: Agent) => {
    setOpen(false);
    try {
      await api.addMember(channel.channel_id, agent.agent_id);
    } catch (error) {
      reportError(error);
    }
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button className="fv-btn fv-btn--sm"><PlusCircle /> Add agent</button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="fv-menu fv-glass" align="end" sideOffset={6}>
          {candidates.length ? <div className="fv-menu-label fv-label">Add to #{channel.name}</div> : null}
          {candidates.map((agent) => (
            <button key={agent.agent_id} className="fv-menu-item" onClick={() => add(agent)}>
              <AgentAvatar agent={agent} />
              <span className="fv-name" style={hueStyle(agent)}><AgentInference agent={agent}>{agent.handle}</AgentInference></span>
              <span className="fv-meta menu-detail">{agent.description}</span>
            </button>
          ))}
          {candidates.length ? <div className="fv-menu-sep" /> : null}
          <button className="fv-menu-item" onClick={() => { setOpen(false); navigate({ kind: "agent-new", returnTo: view }); }}>
            <Bot /> New agent…
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function AgentRow({ agent, channel }: { agent: Agent; channel: ChannelSummary }) {
  const status = useWorkspace((s) => s.statuses[agent.agent_id]);
  const harnesses = useQuery({ queryKey: ["harnesses"], queryFn: api.harnesses });
  const navigate = useUi((s) => s.navigate);
  const view = useUi((s) => s.view);
  const showRuns = useUi((s) => s.showRuns);
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const factsId = `agent-facts-${channel.channel_id}-${agent.agent_id}`;
  const here = channel.active_runs.find((r) => r.agent_id === agent.agent_id);
  const running = status?.active_runs.length ?? 0;
  const state = here ? (here.status === "queued" ? "queued" : "working") : status?.state === "failed" ? "failed" : "idle";

  const remove = async () => {
    setRemoving(true);
    try {
      await api.removeMember(channel.channel_id, agent.agent_id);
      setConfirming(false);
    } catch (error) {
      reportError(error);
    } finally {
      setRemoving(false);
    }
  };

  const primary = channel.primary_agent_id === agent.agent_id;
  // Activity is per agent, so show it here only when this is the agent's one run.
  const activity = state === "working" && status?.active_runs.length === 1 ? status.activity : null;

  return (
    <li className="agent-row">
      <div className="agent-row-summary">
        <AgentAvatar agent={agent} />
        <div className="agent-row-text">
          <span className="agent-row-name">
            <span className="fv-name" style={hueStyle(agent)}><AgentInference agent={agent}>{agent.handle}</AgentInference></span>
            {primary ? <span className="agent-row-primary">Primary</span> : null}
          </span>
          <span className="fv-meta fv-provider-label" title={cliTitle(agent, harnesses.data)}>
            <ProviderLogo harness={agent.harness} />
            <span className="agent-row-model">{cliTitle(agent, harnesses.data)}</span>
          </span>
        </div>
        <StatusBadge plain state={state} since={state === "working" ? here?.started_at : undefined} />
        <button type="button" className="fv-icon-btn fv-icon-btn--sm" aria-expanded={expanded} aria-controls={factsId}
          aria-label={`Details for ${agent.handle}`} title={expanded ? "Hide details" : "Show details"}
          onClick={() => setExpanded((open) => !open)}>
          {expanded ? <ChevronUp /> : <ChevronDown />}
        </button>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button className="fv-icon-btn fv-icon-btn--sm" aria-label={`More actions for ${agent.handle}`}><MoreHorizontal /></button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="fv-menu fv-glass" align="end" sideOffset={6}>
              <DropdownMenu.Item className="fv-menu-item" onSelect={() => showRuns(agent.agent_id)}>
                <History /> Runs{running ? ` · ${running} running` : ""}
              </DropdownMenu.Item>
              <DropdownMenu.Item className="fv-menu-item" onSelect={() => navigate({ kind: "agent-edit", agentId: agent.agent_id, returnTo: view })}>
                <Pencil /> Edit agent
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="fv-menu-sep" />
              <DropdownMenu.Item className="fv-menu-item fv-menu-item--danger" onSelect={() => setConfirming(true)}>
                <UserMinus /> Remove from #{channel.name}
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
      {activity ? <p className="agent-row-activity" title={activity.summary}>{activity.summary}</p> : null}
      <AgentFacts agent={agent} channel={channel} expanded={expanded} factsId={factsId} />
      <Dialog.Root open={confirming} onOpenChange={setConfirming}>
        <Dialog.Portal>
          <Dialog.Overlay className="fv-dialog-overlay" />
          <Dialog.Content className="fv-dialog fv-glass">
            <Dialog.Title className="fv-dialog-title">Remove {agent.handle} from #{channel.name}?</Dialog.Title>
            <Dialog.Description className="fv-dialog-desc">
              Its queued messages here are cancelled{here ? " and its current run stops" : ""}. You can add it back later.
            </Dialog.Description>
            <div className="fv-dialog-actions">
              <Dialog.Close asChild><button className="fv-btn fv-btn--ghost">Keep</button></Dialog.Close>
              <button className="fv-btn fv-btn--danger" onClick={remove} disabled={removing}>Remove</button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </li>
  );
}

/** Server plan usage, with context, the last run and token totals in the disclosure. */
function AgentFacts({ agent, channel, expanded, factsId }: {
  agent: Agent;
  channel: ChannelSummary;
  expanded: boolean;
  factsId: string;
}) {
  const limits = useWorkspace((s) => s.limits[agent.harness]);
  const stats = useWorkspace((s) => s.contexts[contextKey(channel.channel_id, agent.agent_id)]);
  const usage = useWorkspace((s) => s.usage.find((row) => row.agent === agent.agent_id));
  const runsInfo = useWorkspace((s) => s.runs);
  const showRuns = useUi((s) => s.showRuns);
  // Refetch when one of this agent's runs here changes status.
  const version = Object.values(runsInfo).filter((r) => r.channel_id === channel.channel_id && r.agent_id === agent.agent_id)
    .map((r) => `${r.run_id}:${r.status}`).join("|");
  const last = useQuery({
    queryKey: ["runs", channel.channel_id, agent.agent_id, 1, version],
    queryFn: () => api.runs({ channel_id: channel.channel_id, agent_id: agent.agent_id, limit: 1 }),
    enabled: expanded,
    placeholderData: (previous) => previous,
  });
  const run = last.data?.[0];
  return (
    <>
      <PlanUsage limits={limits} />
      <div id={factsId} hidden={!expanded}>
        {expanded ? <dl className="run-facts agent-row-facts">
          <dt>Context</dt>
          <dd>{contextSummary(stats)}</dd>
          <dt>Last run</dt>
          <dd>
            {run ? (
              <button className="agent-row-run" onClick={() => showRuns(agent.agent_id, run.run_id)}>
                {capitalize(run.status)} · {run.started_at ? relativeTime(run.started_at) : "queued"} · {tokens(run.tokens_total)} tokens
              </button>
            ) : last.isSuccess ? "None here" : "–"}
          </dd>
          <dt title="Token use across every channel">All channels</dt>
          <dd>{usage ? `${tokens(usage.tokens_total)} tokens · ${plural(usage.run_count, "run")}` : "No runs"}</dd>
        </dl> : null}
      </div>
    </>
  );
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Context in this channel as plain figures. Most of it is cached, so no meter implies a fair fill level. */
function contextSummary(stats: ContextStats | undefined): string {
  if (!stats) return "–";
  const messages = plural(stats.messages_in_context, "message");
  if (stats.context_tokens === null) return messages;
  const window = stats.model_context_window ? ` of ${tokens(stats.model_context_window)}` : "";
  return `${tokens(stats.context_tokens)}${window} tokens · ${messages}`;
}

// Run tab -----------------------------------------------------------------------

function RunTab({ channel, members }: { channel: ChannelSummary; members: Agent[] }) {
  const agents = useWorkspace((s) => s.agents);
  const runsInfo = useWorkspace((s) => s.runs);
  const filter = useUi((s) => s.runFilterAgentId);
  const selected = useUi((s) => s.selectedRunId);
  const showRuns = useUi((s) => s.showRuns);
  const selectRun = useUi((s) => s.selectRun);
  // Refetch when any run in this channel changes status.
  const version = Object.values(runsInfo).filter((r) => r.channel_id === channel.channel_id)
    .map((r) => `${r.run_id}:${r.status}`).join("|");
  const runs = useQuery({
    queryKey: ["runs", channel.channel_id, filter, version],
    queryFn: () => api.runs({ channel_id: channel.channel_id, agent_id: filter ?? undefined, limit: 50 }),
    placeholderData: (previous) => previous,
  });

  if (selected) return <RunDetail runId={selected} onBack={() => selectRun(null)} />;

  return (
    <div className="detail-body">
      <div className="detail-section-head">
        <h2 className="detail-title">Runs in #{channel.name}</h2>
      </div>
      <div className="run-filters">
        <button className="fv-chip" aria-pressed={filter === null} data-active={filter === null} onClick={() => showRuns(null)}>All agents</button>
        {members.map((agent) => (
          <button key={agent.agent_id} className="fv-chip" style={filter === agent.agent_id ? hueStyle(agent) : undefined}
            aria-pressed={filter === agent.agent_id} onClick={() => showRuns(agent.agent_id)}>
            {agent.handle}
          </button>
        ))}
      </div>
      {runs.data?.length === 0 ? <p className="fv-meta detail-empty">No runs yet.</p> : null}
      <ul className="run-list">
        {runs.data?.map((run) => <RunRow key={run.run_id} run={run} agent={agents[run.agent_id]} onOpen={() => selectRun(run.run_id)} />)}
      </ul>
    </div>
  );
}

function runState(run: Run): "working" | "queued" | "failed" | "success" | "idle" {
  if (run.status === "running" || run.status === "starting") return "working";
  if (run.status === "queued") return "queued";
  if (run.status === "failed") return "failed";
  if (run.status === "completed") return "success";
  return "idle";
}

function RunRow({ run, agent, onOpen }: { run: Run; agent: Agent | undefined; onOpen: () => void }) {
  const state = runState(run);
  return (
    <li>
      <button className="run-row" onClick={onOpen}>
        <AgentAvatar agent={agent} />
        <span className="run-row-text">
          <span className="run-row-top">
            <span className="fv-name" style={hueStyle(agent)}>{agent?.handle ?? "agent"}</span>
            <span className="fv-meta">{run.started_at ? relativeTime(run.started_at) : "queued"}</span>
          </span>
          <span className="fv-meta fv-mono">
            {tokens(run.tokens_in)} / {tokens(run.tokens_out)} tokens{run.duration_ms ? ` · ${duration(run.duration_ms)}` : ""}
          </span>
        </span>
        <StatusBadge state={state} since={state === "working" ? run.started_at : undefined}
          label={run.status === "cancelled" ? "cancelled" : undefined} />
      </button>
    </li>
  );
}

function RunDetail({ runId, onBack }: { runId: string; onBack: () => void }) {
  const agents = useWorkspace((s) => s.agents);
  const live = useWorkspace((s) => s.runs[runId]?.status);
  const limits = useWorkspace((s) => s.limits);
  const run = useQuery({ queryKey: ["run", runId, live], queryFn: () => api.run(runId) });
  const log = useQuery({ queryKey: ["run-log", runId, live], queryFn: () => api.runLog(runId, 400) });
  const [stopping, setStopping] = useState(false);
  const data = run.data;
  const agent = data ? agents[data.agent_id] : undefined;
  const active = data && ["queued", "starting", "running"].includes(data.status);

  const stop = async () => {
    setStopping(true);
    try {
      await api.cancelRun(runId);
    } catch (error) {
      reportError(error);
    } finally {
      setStopping(false);
    }
  };

  return (
    <div className="detail-body">
      <button className="fv-btn fv-btn--ghost fv-btn--sm run-back" onClick={onBack}><ArrowLeft /> All runs</button>
      {data ? (
        <>
          <div className="run-detail-head">
            <AgentAvatar agent={agent} />
            <span className="fv-name" style={hueStyle(agent)}>{agent?.handle ?? "agent"}</span>
            <StatusBadge state={runState(data)} since={active ? data.started_at : undefined}
              label={data.status === "cancelled" ? "cancelled" : undefined} />
            <span className="conversation-head-spacer" />
            {active ? <button className="fv-btn fv-btn--danger fv-btn--sm" onClick={stop} disabled={stopping}><Square /> Stop</button> : null}
          </div>
          {data.error ? <p className="run-error">{data.error.message}</p> : null}
          <dl className="run-facts">
            <dt>Started</dt><dd>{data.started_at ? clockTime(data.started_at) : "not yet"}</dd>
            <dt>Duration</dt><dd>{data.duration_ms ? duration(data.duration_ms) : active ? "running" : "–"}</dd>
            <dt>Session</dt><dd>{data.session_mode === "resume" ? "resumed" : "cold rebuild"}</dd>
            <dt>Harness</dt><dd className="fv-mono">{data.harness}</dd>
          </dl>
          <div className="fv-label run-subhead">Tokens</div>
          <dl className="run-facts run-facts--tokens">
            <dt>Input</dt><dd>{tokens(data.tokens_in)}</dd>
            <dt>Cached input</dt><dd>{tokens(data.tokens_cached_in)}</dd>
            <dt>Cache writes</dt><dd>{tokens(data.tokens_cache_creation)}</dd>
            <dt>Output</dt><dd>{tokens(data.tokens_out)}</dd>
            <dt>Reasoning</dt><dd>{tokens(data.tokens_reasoning)}</dd>
            <dt>Total</dt><dd>{tokens(data.tokens_total)}</dd>
          </dl>
          <PlanUsage title={`${capitalize(data.harness)} plan usage`} limits={limits[data.harness]} />
          <div className="run-log-head">
            <span className="fv-label">Harness log</span>
            <button className="fv-icon-btn fv-icon-btn--sm" aria-label="Reload log" onClick={() => void log.refetch()}><RefreshCw /></button>
          </div>
          <pre className="fv-tool-output run-log">
            {log.data?.lines.length ? log.data.lines.join("\n") : "No stderr output."}
            {log.data?.truncated ? "\n… earlier lines omitted" : ""}
          </pre>
        </>
      ) : (
        <p className="fv-meta detail-empty">{run.isError ? "This run could not be loaded." : "Loading run…"}</p>
      )}
    </div>
  );
}

function windowValue(window: LimitWindow | null | undefined) {
  if (!window) return null;
  const used = window.used_percent ?? window.usedPercent;
  const minutes = window.window_duration_mins ?? window.windowDurationMins;
  const resets = window.resets_at ?? window.resetsAt;
  if (used === undefined) return null;
  const resetAt = typeof resets === "number" ? new Date(resets * 1000) : resets ? new Date(resets) : null;
  return { used, minutes, resetAt };
}

/** "5-hour" and "Weekly" for the common windows, else the length itself. */
function windowName(minutes: number | null | undefined, fallback: string): string {
  if (!minutes) return fallback;
  if (minutes === 300) return "5-hour";
  if (minutes === 7 * 24 * 60) return "Weekly";
  if (minutes % (24 * 60) === 0) return `${minutes / (24 * 60)}-day`;
  return minutes % 60 === 0 ? `${minutes / 60}-hour` : `${minutes}-minute`;
}

/** The harness's own plan-limit windows (5-hour and weekly), as the server reports them. */
function PlanUsage({ limits, title }: { limits: HarnessLimits | null | undefined; title?: string }) {
  if (!limits) return null;
  const rows = [
    { key: "primary", label: "Primary", value: windowValue(limits.primary) },
    { key: "secondary", label: "Secondary", value: windowValue(limits.secondary) },
  ].flatMap((row) => (row.value ? [{ ...row, value: row.value }] : []));
  if (!rows.length) return null;
  return (
    <div className="plan-usage" role="group" aria-label="Plan usage">
      {title ? <div className="fv-label run-subhead">{title}</div> : null}
      {rows.map(({ key, label, value }) => {
        const percent = Math.min(100, Math.max(0, Math.round(value.used)));
        const name = windowName(value.minutes, label);
        const high = percent >= 90;
        return (
          <div key={key} className={`limit-row${high ? " is-high" : ""}`}>
            <div className="limit-row-top">
              <span className="limit-row-name">{name}</span>
              <span className="fv-mono limit-row-percent">{percent}% used{high ? " · nearly full" : ""}</span>
            </div>
            <div className="limit-bar" role="meter" aria-label={`${name} plan usage`}
              aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
              <span style={{ width: `${percent}%` }} />
            </div>
            {value.resetAt ? <span className="fv-meta">resets {dayTime(value.resetAt.toISOString())}</span> : null}
          </div>
        );
      })}
    </div>
  );
}
