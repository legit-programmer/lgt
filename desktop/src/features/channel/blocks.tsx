import { AgentInference } from "../../components/AgentInference";
import { useEffect, useRef, useState } from "react";
import {
  ArrowLeftRight, ArrowRight, Ban, Bookmark, ChevronDown, ChevronRight, Clock, CornerDownLeft, CornerDownRight, FileText, Folder,
  Focus, Hash, History, MessagesSquare, Pencil, Reply, RotateCcw, Square, Terminal, UserMinus, UserPlus, X,
} from "lucide-react";
import { api } from "../../api/client";
import type {
  Agent, AttachmentSummary, RoutingPayload, RunStatusPayload, ToolCallPayload, ToolResultPayload,
  WorkspaceEvent, MessagePayload,
} from "../../api/types";
import { AgentAvatar, PersonAvatar } from "../../components/Avatar";
import { EverythingMark } from "../../components/EverythingMark";
import { Collapsible } from "../../components/Collapsible";
import { Markdown } from "../../components/Markdown";
import { Elapsed, StatusBadge, WorkingDots } from "../../components/Status";
import { authorName, hueStyle } from "../../lib/agents";
import { bytes, clockTime, dayTime, displayPath, duration, plural, relativePaths } from "../../lib/format";
import {
  lastLine, threadCounts, toolGroupSummary, toolName, type DelegatedBlock, type HumanBlock, type RunBlock, type ThreadInfo, type ToolEntry,
} from "../../lib/timeline";
import { downloadAttachment, useBlobUrl } from "../../lib/media";
import { useUi } from "../../store/ui";
import { reportError, useWorkspace, type RunInfo } from "../../store/workspace";
import { replySelection } from "../../lib/reply-selection";
import { ReplyQuoteView } from "./ReplyQuote";
import { SkillRecovery } from "./SkillRecovery";
import { SaveMessageButton } from "../saved/SaveMessageButton";
import { ToolImages } from "./ToolImages";

export interface BlockContext {
  channelId: string;
  /** DMs have no detail panel, so run links are channel-only. */
  isDm: boolean;
  archived?: boolean;
  /** Shown in Everything's side panel, which has no run history or artefact tabs. */
  embedded?: boolean;
  /** The channel's working directory; tool rows show paths relative to it. */
  cwd: string;
  agents: Record<string, Agent>;
  memberIds: ReadonlySet<string>;
  handles: ReadonlySet<string>;
  displayName: string;
  runs: Record<string, RunInfo>;
  onReply: (seq: number, selection?: string) => void;
}

export function MessageContent({ message, text, ctx, collapsible, inThread }: {
  message: WorkspaceEvent<MessagePayload>; text: string; ctx: BlockContext;
  /** Cap a long body with a fade and Show more (the person's own messages). */
  collapsible?: boolean;
  /** Threads have no Reply gutter; their save control sits inline. */
  inThread?: boolean;
}) {
  const body = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<string | null>(null);
  useEffect(() => {
    const update = () => setSelection(replySelection(body.current, window.getSelection()));
    document.addEventListener("selectionchange", update);
    return () => document.removeEventListener("selectionchange", update);
  }, []);
  return (
    <div className="fv-reply-message" data-seq={message.seq} data-message-seq={message.seq}>
      {message.payload.reply ? <ReplyQuoteView quote={message.payload.reply} displayName={ctx.displayName} /> : null}
      <div ref={body} className="fv-message-text">
        {collapsible
          ? <Collapsible><Markdown text={text} handles={ctx.handles} agents={ctx.agents} /></Collapsible>
          : <Markdown text={text} handles={ctx.handles} agents={ctx.agents} />}
      </div>
      {message.payload.artefact ? <button className="fv-btn fv-btn--sm" disabled={message.payload.artefact.cwd !== ctx.cwd}
        title={message.payload.artefact.cwd !== ctx.cwd ? "This artefact belongs to a previous working directory" : undefined}
        onClick={() => {
          const ui = useUi.getState();
          if (ctx.embedded) ui.openChannel(ctx.channelId);
          ui.openArtefact(ctx.channelId, ctx.cwd, message.payload.artefact!.path);
        }}>
        <FileText /> Open {message.payload.artefact.name}
      </button> : null}
      <div className={`fv-reply-actions${selection ? " has-selection" : ""}`}>
        {!ctx.archived && !inThread ? <button className="fv-btn fv-btn--ghost fv-btn--sm" aria-label={`Reply to message #${message.seq}`}
          onClick={() => ctx.onReply(message.seq)} title="Reply"><Reply /> <span className="action-label">Reply</span></button> : null}
        {(message.author_kind === "human" || message.author_kind === "agent") ? (
          <SaveMessageButton channelId={message.channel_id} seq={message.seq} />
        ) : null}
        {selection && !ctx.archived && !inThread ? (
          <button className="fv-btn fv-btn--ghost fv-btn--sm" aria-label={`Reply to selected text in message #${message.seq}`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => ctx.onReply(message.seq, selection)}><Reply /> Quote</button>
        ) : null}
      </div>
    </div>
  );
}

function AgentChip({ agent, fallback }: { agent: Agent | undefined; fallback?: string }) {
  return (
    <span className="fv-chip" style={hueStyle(agent)}>
      <AgentAvatar agent={agent} className="chip-avatar" />
      {agent ? <AgentInference agent={agent}>{agent.handle}</AgentInference> : fallback ?? "agent"}
    </span>
  );
}

// Human messages ------------------------------------------------------------

export function HumanMessage({ block, ctx }: { block: HumanBlock; ctx: BlockContext }) {
  const [cancelling, setCancelling] = useState(false);
  const [steering, setSteering] = useState(false);
  const queued = block.queuedFor.length > 0 || block.awaitingRoute;
  const cancel = async () => {
    setCancelling(true);
    try {
      await api.cancelDelivery(ctx.channelId, block.event.seq);
    } catch (error) {
      reportError(error);
    } finally {
      setCancelling(false);
    }
  };
  // The message leaves the queue when the server reports the delivery.
  const steer = async (agentId: string) => {
    setSteering(true);
    try {
      await api.steerDelivery(ctx.channelId, block.event.seq, agentId);
    } catch (error) {
      reportError(error);
    } finally {
      setSteering(false);
    }
  };
  const handleOf = (id: string) => ctx.agents[id]?.handle ?? "agent";
  const className = ["fv-msg", "fv-msg--human", queued && "fv-msg--queued", block.cont && !queued && "fv-msg--cont"]
    .filter(Boolean).join(" ");
  const showHead = !block.cont || queued;
  return (
    <article className={className} data-seq={block.event.seq}>
      {showHead ? <PersonAvatar name={ctx.displayName} /> : <span />}
      <div style={{ minWidth: 0 }}>
        {showHead ? (
          <div className="fv-msg-head">
            <span className="fv-msg-author">{ctx.displayName}</span>
            {queued ? (
              <>
                <span className="fv-chip fv-chip--queued">
                  <Clock />
                  {block.awaitingRoute ? "routing…" : `queued → ${block.queuedFor.map((id) => ctx.agents[id]?.handle ?? "agent").join(", ")}`}
                </span>
                {!block.awaitingRoute ? <span className="fv-meta">sends when it's free</span> : null}
              </>
            ) : (
              <span className="fv-meta">{clockTime(block.event.ts)}</span>
            )}
            {block.edited ? <span className="fv-meta">edited</span> : null}
          </div>
        ) : null}
        <div className="fv-msg-body">
          <MessageContent message={block.event} text={block.text} ctx={ctx} collapsible />
          <Attachments items={block.attachments} />
        </div>
      </div>
      {queued ? (
        <div className="fv-msg-actions">
          {block.steerableFor.map((id) => (
            <button key={id} className="fv-btn fv-btn--ghost fv-btn--sm" onClick={() => void steer(id)}
              disabled={steering || cancelling} title={`Send now into ${handleOf(id)}'s current turn`}>
              <CornerDownRight /> {block.queuedFor.length > 1 ? `Steer ${handleOf(id)}` : "Steer"}
            </button>
          ))}
          <button className="fv-btn fv-btn--ghost fv-btn--sm" onClick={cancel} disabled={cancelling || steering}>
            Cancel
          </button>
        </div>
      ) : null}
    </article>
  );
}

export function Attachments({ items }: { items: AttachmentSummary[] }) {
  if (!items.length) return null;
  return (
    <div className="fv-attachments">
      {items.map((item) => <AttachmentLink key={item.attachment_id} item={item} />)}
    </div>
  );
}

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

function AttachmentLink({ item }: { item: AttachmentSummary }) {
  const url = api.attachmentUrl(item.attachment_id);
  const image = IMAGE_TYPES.has(item.media_type);
  const thumb = useBlobUrl(image ? api.thumbnailUrl(item.attachment_id) : null);
  const save = () => {
    void downloadAttachment(url, item.filename).catch(reportError);
  };
  if (image && !thumb.failed) {
    return (
      <button type="button" className="fv-attachment fv-attachment--image" onClick={save} title={`Save ${item.filename}`}>
        {thumb.src ? <img src={thumb.src} alt={item.filename} /> : <span className="attachment-placeholder" />}
      </button>
    );
  }
  return (
    <button type="button" className="fv-attachment" onClick={save} title={`Save ${item.filename}`}>
      <FileText size={16} />
      <span className="fv-attachment-name">{item.filename}</span>
      <span className="fv-meta">{bytes(item.size_bytes)}</span>
    </button>
  );
}

/** Work Everything handed to this channel. It reads like a teammate's request, with the task's title. */
export function DelegatedMessage({ block, ctx }: { block: DelegatedBlock; ctx: BlockContext }) {
  const payload = block.event.payload;
  return (
    <article className="fv-msg" data-seq={block.event.seq}>
      <EverythingMark />
      <div style={{ minWidth: 0 }}>
        <div className="fv-msg-head">
          <span className="fv-msg-author">Everything</span>
          {block.queuedFor.length ? (
            <span className="fv-chip fv-chip--queued">
              <Clock /> {`queued → ${block.queuedFor.map((id) => ctx.agents[id]?.handle ?? "agent").join(", ")}`}
            </span>
          ) : <span className="fv-meta">{clockTime(block.event.ts)}</span>}
          {payload.everything_task ? <span className="fv-meta">handed over: {payload.everything_task.title}{payload.everything_task.focus_mode === undefined ? "" : ` · focus ${payload.everything_task.focus_mode ? "on" : "off"}`}</span> : null}
        </div>
        <div className="fv-msg-body">
          <MessageContent message={block.event} text={payload.text} ctx={ctx} collapsible />
        </div>
      </div>
    </article>
  );
}

// Agent run segments --------------------------------------------------------

export function RunSegment({ block, ctx }: { block: RunBlock; ctx: BlockContext }) {
  const agent = ctx.agents[block.agentId];
  const run = block.runId ? ctx.runs[block.runId] : undefined;
  const partial = useWorkspace((s) => (block.live && block.runId ? s.partials[block.runId]?.text : undefined));
  const [stopping, setStopping] = useState(false);
  const live = block.live;
  const queuedRun = live && block.status === "queued";
  // A threaded run keeps its progress, tools and streaming text in the thread; the channel keeps the final reply.
  const thread = block.thread;
  const threadShown = thread !== null && (thread.updates > 0 || thread.tools > 0 || (live && !!partial));

  const stop = async () => {
    if (!block.runId) return;
    setStopping(true);
    try {
      await api.cancelRun(block.runId);
    } catch (error) {
      reportError(error);
      setStopping(false);
    }
  };

  const className = ["fv-msg", live && "fv-msg--live", block.cont && "fv-msg--cont"].filter(Boolean).join(" ");
  return (
    <article className={className} data-seq={block.seq}>
      {block.cont ? <span /> : agent ? <AgentInference agent={agent}><AgentAvatar agent={agent} state={live ? (queuedRun ? "queued" : "working") : null} /></AgentInference> : <AgentAvatar agent={agent} />}
      <div style={{ minWidth: 0 }}>
        {!block.cont ? (
          <div className="fv-msg-head">
            <span className="fv-name" style={hueStyle(agent)}>{agent ? <AgentInference agent={agent}>{agent.handle}</AgentInference> : "agent"}</span>
            {live ? (
              <StatusBadge state={queuedRun ? "queued" : "working"} since={queuedRun ? undefined : run?.started_at ?? block.ts}
                label={queuedRun ? "waiting for a run slot" : undefined} />
            ) : (
              <span className="fv-meta">{clockTime(block.ts)}</span>
            )}
            {live && block.runId ? (
              <button className="fv-btn fv-btn--danger fv-btn--sm fv-msg-stop" onClick={stop} disabled={stopping}>
                <Square /> Stop
              </button>
            ) : null}
          </div>
        ) : null}
        <div className="fv-msg-body">
          {block.messages.map((message) => (
            <MessageContent key={message.seq} message={message} text={message.payload.text} ctx={ctx} />
          ))}
          {live && partial && !thread ? (
            <div className="partial-text">
              <Markdown text={partial} handles={ctx.handles} agents={ctx.agents} caret />
            </div>
          ) : null}
          {live && !partial && !threadShown && !block.messages.length && !block.tools.length && !queuedRun ? (
            <p className="partial-text fv-meta">{block.status === "running" ? "Working…" : "Starting…"}</p>
          ) : null}
        </div>
        {thread && threadShown ? <ThreadLink thread={thread} live={live} partial={partial} /> : null}
        {block.tools.length ? <ToolList tools={block.tools} live={live} cwd={ctx.cwd} /> : null}
        {block.toolSummary ? (
          <div className="fv-tools"><div className="fv-tool">
            <Terminal />
            <span className="fv-tool-name">ran {plural(block.toolSummary.total, "tool")}</span>
            <span className="fv-tool-summary">{Object.entries(block.toolSummary.tools)
              .map(([name, count]) => count > 1 ? `${name} ×${count}` : name).join(" · ")}</span>
          </div></div>
        ) : null}
      </div>
    </article>
  );
}

/** The channel's handle on a run's thread: counts, and while live, the latest step on one line. */
function ThreadLink({ thread, live, partial }: { thread: ThreadInfo; live: boolean; partial: string | undefined }) {
  const open = useUi((s) => s.detailOpen && s.detailTab === "thread" && s.threadRunId === thread.runId);
  const openThread = useUi((s) => s.openThread);
  const closeThread = useUi((s) => s.closeThread);
  const counts = threadCounts(thread.updates, thread.tools);
  const preview = live ? (partial ? lastLine(partial) : thread.preview) : null;
  return (
    <button type="button" className={`fv-thread-link${open ? " is-open" : ""}${live ? " fv-thread-link--live" : ""}`}
      data-thread-id={thread.runId} aria-expanded={open} aria-controls={open ? "run-thread" : undefined}
      aria-label={`${open ? "Close" : "Open"} run thread${counts ? `, ${counts}` : ""}`}
      onClick={() => (open ? closeThread() : openThread(thread.runId))}>
      <MessagesSquare />
      <span className="fv-thread-label">Run thread</span>
      {counts ? <span className="fv-thread-count">{counts}</span> : null}
      {thread.errors ? <span className="fv-chip fv-chip--failed">{thread.errors} err</span> : null}
      {preview ? <span className="fv-thread-preview" title={preview}>{preview}</span> : null}
      <ChevronRight className="fv-thread-chevron" />
    </button>
  );
}

function ToolList({ tools, live, cwd }: { tools: ToolEntry[]; live: boolean; cwd: string }) {
  const [open, setOpen] = useState(false);
  // A live run shows its rows; finished groups of two or more collapse.
  if (live || tools.length === 1) {
    const visible = live ? tools.slice(-3) : tools;
    return (
      <div className="fv-tools">
        {live && tools.length > visible.length ? (
          <div className="fv-tool fv-tool-more">
            <span />
            <span className="fv-tool-summary">{plural(tools.length - visible.length, "earlier tool")}</span>
          </div>
        ) : null}
        {visible.map((entry) => <ToolRow key={entry.call.seq} entry={entry} cwd={cwd} />)}
      </div>
    );
  }
  const summary = toolGroupSummary(tools);
  return (
    <div className="fv-tools">
      <button className="fv-tool fv-tool--group" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? <ChevronDown /> : <ChevronRight />}
        <span className="fv-tool-name">ran {plural(summary.count, "tool")}</span>
        <span className="fv-tool-summary">{summary.parts.join(" · ")}</span>
        <span className="fv-tool-meta">
          {summary.errors ? (
            <span className="fv-chip fv-chip--failed">{summary.errors} err</span>
          ) : summary.pending ? null : (
            <span className="fv-chip fv-chip--success">pass</span>
          )}
          {summary.durationMs ? duration(summary.durationMs) : null}
        </span>
      </button>
      {/* A long group scrolls inside its well instead of pushing the reply away. */}
      {open ? <div className="fv-tool-group-rows">{tools.map((entry) => <ToolRow key={entry.call.seq} entry={entry} cwd={cwd} child />)}</div> : null}
    </div>
  );
}

export function ToolRow({ entry, cwd, child }: { entry: ToolEntry; cwd: string; child?: boolean }) {
  const [open, setOpen] = useState(false);
  const call: ToolCallPayload = entry.call.payload;
  const result: ToolResultPayload | undefined = entry.result?.payload;
  const error = result?.is_error;
  const pending = !entry.result;
  const output = result?.output ?? "";
  const firstLine = output.split(/\r?\n/).find((line) => line.trim()) ?? "";
  return (
    <>
      <button className={`fv-tool${child ? " fv-tool--child" : ""}${error ? " fv-tool--error" : ""}`}
        data-seq={entry.call.seq} data-tool-seq={entry.call.seq}
        onClick={() => setOpen(!open)} aria-expanded={open} disabled={pending && !call.input}>
        {pending ? <span className="tool-glyph"><WorkingDots /></span> : open ? <ChevronDown /> : <ChevronRight />}
        <span className="fv-tool-name">{toolName(call)}</span>
        <span className="fv-tool-summary" title={call.summary ?? undefined}>{relativePaths(call.summary ?? "", cwd)}</span>
        <span className="fv-tool-meta">
          {pending ? <Elapsed since={entry.call.ts} /> : duration(result?.duration_ms)}
        </span>
      </button>
      {!pending && firstLine && !open ? (
        <div className="fv-tool-result">
          <span className="tool-result-line"><CornerDownLeft size={11} /> {relativePaths(firstLine, cwd)}</span>
          <span>{result?.lines !== undefined ? `${plural(result.lines, "line")} · ` : ""}{bytes(result?.bytes)}</span>
        </div>
      ) : null}
      {result?.images?.length || result?.images_omitted ? (
        <ToolImages images={result.images ?? []} omitted={result.images_omitted} />
      ) : null}
      {open ? (
        <pre className="fv-tool-output">
          {output || JSON.stringify(call.input, null, 2)}
          {result?.truncated ? "\n… output truncated" : ""}
        </pre>
      ) : null}
    </>
  );
}

// Notices ----------------------------------------------------------------------

export function RoutingNotice({ event, ctx }: { event: WorkspaceEvent<RoutingPayload>; ctx: BlockContext }) {
  const payload = event.payload;
  const targets = payload.agents.map((id) => ctx.agents[id]).filter((agent): agent is Agent => !!agent);
  const historicSuggestions = (payload.suggested_agents ?? []).map((id) => ctx.agents[id]).filter((agent): agent is Agent => !!agent);
  const once = payload.method === "send_once";
  const everything = useWorkspace((s) => s.everything);
  if (payload.method === "everything" && !targets.length) {
    return (
      <div className="fv-notice">
        <ArrowRight />
        <span>Sent to {everything ? `@${everything.alias}` : "Everything"}, who replies in Everything</span>
        {everything?.channel_id && !ctx.embedded ? (
          <button className="fv-btn fv-btn--ghost fv-btn--sm" onClick={() => useUi.getState().openChannel(everything.channel_id!)}>
            Open
          </button>
        ) : null}
      </div>
    );
  }
  const reason = payload.reason && !once ? `reason: ${payload.reason}` : null;
  const error = payload.error ? `error: ${payload.error}` : null;
  return (
    <div className={`fv-notice${targets.length ? "" : " fv-notice--failed"}`}>
      {targets.length ? <ArrowRight /> : <Ban />}
      {targets.length ? (
        <>
          <span>{once ? "Sent once to" : payload.method === "router" ? "Previously routed to" : "Delivered to"}</span>
          {targets.map((agent) => <AgentChip key={agent.agent_id} agent={agent} />)}
        </>
      ) : <span className="notice-text">No agent received this message</span>}
      {reason ? <span>{reason}</span> : null}
      {error ? <span>{error}</span> : null}
      {historicSuggestions.length ? (
        <span className="fv-meta">Suggested then: {historicSuggestions.map((agent) => `@${agent.handle}`).join(", ")}</span>
      ) : null}
    </div>
  );
}

export function RunEnd({ event, ctx }: { event: WorkspaceEvent<RunStatusPayload>; ctx: BlockContext }) {
  const payload = event.payload;
  const agent = ctx.agents[payload.agent_id];
  const showRuns = useUi((s) => s.showRuns);
  const navigate = useUi((s) => s.navigate);
  if (payload.status === "failed") {
    const skillFailure = ["permission", "skill_unavailable"].includes(payload.error?.code ?? "");
    return (
      <div className="fv-run fv-run--failed" role="alert" data-seq={event.seq}>
        <div className="fv-run-head">
          <span className="fv-run-state"><Square fill="currentColor" /> Run failed</span>
          <AgentChip agent={agent} />
        </div>
        <p className="fv-run-detail">{payload.text ?? payload.error?.message ?? "The harness reported an error."}</p>
        <div className="fv-run-actions">
          {skillFailure ? <SkillRecovery channelId={ctx.channelId} payload={payload} /> : agent ? (
            <button className="fv-btn fv-btn--sm" onClick={() => navigate({ kind: "agent-edit", agentId: agent.agent_id,
              returnTo: { kind: "channel", channelId: ctx.channelId } })}><Pencil /> Edit {agent.handle}</button>
          ) : null}
          {!ctx.isDm && !ctx.embedded ? (
            <button className="fv-btn fv-btn--ghost fv-btn--sm" onClick={() => showRuns(payload.agent_id, payload.run_id)}>
              <History /> View run
            </button>
          ) : null}
        </div>
      </div>
    );
  }
  const cutOff = payload.error?.code === "interrupted";
  return (
    <div className="fv-run" title={payload.error?.message} data-seq={event.seq}>
      <Square />
      <AgentChip agent={agent} />
      <span>run {cutOff ? "cut off" : "stopped"}{payload.duration_ms !== null && payload.duration_ms !== undefined ? ` after ${duration(payload.duration_ms)}` : ""}{cutOff ? ", when Lgt was quit" : ""}</span>
    </div>
  );
}

export function Divider({ event, variant }: { event: WorkspaceEvent; variant: "reset" | "checkpoint" }) {
  if (variant === "reset") {
    return (
      <div className="fv-divider fv-divider--reset" role="separator">
        <span><RotateCcw /> context reset · {dayTime(event.ts)}</span>
      </div>
    );
  }
  const covers = (event.payload as { covers_through_seq?: number }).covers_through_seq;
  return (
    <div className="fv-divider fv-divider--checkpoint" role="separator">
      <span><Bookmark /> checkpoint · earlier context summarized{covers ? ` through #${covers}` : ""}</span>
    </div>
  );
}

export function Notice({ event, ctx }: { event: WorkspaceEvent; ctx: BlockContext }) {
  const everythingAlias = useWorkspace((s) => s.everything?.alias);
  const payload = event.payload as Record<string, unknown>;
  const handle = (id: unknown, fallback: unknown) => (typeof id === "string" && ctx.agents[id]?.handle) || String(fallback ?? "agent");
  switch (event.kind) {
    case "ownership_changed":
      return <div className="fv-notice"><ArrowRight /><span>{handle(payload.primary_agent_id, "agent")} is now the channel primary</span></div>;
    case "agent_transfer": {
      const targets = (payload.targets as string[]).map((id) => handle(id, id)).join(", ");
      return <div className="fv-notice"><ArrowRight /><span>{String(payload.mode)} {String(payload.status)} · {handle(payload.source, "agent")} → {targets}{payload.status === "rejected" ? ` · ${String(payload.text ?? "")}` : ""}</span></div>;
    }
    case "member_added":
      return <div className="fv-notice"><UserPlus /><span>{handle(payload.agent_id, payload.handle)} joined the channel</span></div>;
    case "member_removed":
      return <div className="fv-notice"><UserMinus /><span>{handle(payload.agent_id, payload.handle)} left the channel</span></div>;
    case "cwd_changed":
      return (
        <div className="fv-notice">
          <Folder />
          <span>working directory changed to <span className="fv-mono">{displayPath(String(payload.cwd))}</span>
            {payload.managed ? " (managed)" : ""} · agents start with a fresh session there</span>
        </div>
      );
    case "channel_changed":
      return (
        <div className="fv-notice">
          {payload.focus_mode !== undefined ? <Focus /> : payload.allow_handoff !== undefined ? <ArrowLeftRight /> : <Hash />}
          <span>{payload.archived_at ? "channel archived" : payload.checkpoint_mode !== undefined ?
            `checkpoints: ${payload.checkpoint_mode === "cli" ? "automatic summaries" : "deferred"}` : payload.focus_mode !== undefined ?
            `focus mode ${payload.focus_mode ? "on" : "off"} · applies from the next turn` : payload.allow_handoff !== undefined ?
            `agent handoffs ${payload.allow_handoff ? "enabled" : "disabled"}` : `channel is now #${String(payload.name)}`}</span>
        </div>
      );
    case "delivery_steered":
      return (
        <div className="fv-notice">
          <CornerDownRight />
          <span>{payload.author_handle ? authorName(String(payload.author_handle), everythingAlias) : "you"} steered a message into {handle(String(payload.agent_id), "agent")}'s current turn</span>
        </div>
      );
    case "delivery_cancelled": {
      const ids = (payload.agent_ids as (string | null)[]) ?? [];
      const names = ids.map((id) => (id ? handle(id, "agent") : "routing")).join(", ");
      const text = payload.reason === "context_reset" ? `Fresh context cancelled delivery to ${names}` :
        payload.retracted ? "you cancelled a queued message" : `you cancelled delivery to ${names}`;
      return (
        <div className="fv-notice">
          <X />
          <span>{text}</span>
        </div>
      );
    }
    default:
      return <div className="fv-notice"><span>{String(payload.text ?? event.kind)}</span></div>;
  }
}
