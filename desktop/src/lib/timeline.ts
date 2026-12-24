import type {
  AttachmentSummary, MessagePayload, QueueItem, RoutingPayload, RunStatus, RunStatusPayload,
  ToolCallPayload, ToolResultPayload, ToolSummaryPayload, WorkspaceEvent,
} from "../api/types";

/**
 * Turns a channel's event log into the timeline blocks of the design:
 * human messages, agent run segments with their tool groups, routing
 * notices, run failures, and dividers. Pure, so it is unit tested.
 *
 * Routine delivery to the channel primary has no notice: the reply that follows
 * already shows who answered. Only mentions, skills, historic router picks and
 * deliveries that reached nobody keep their line.
 */

export interface ToolEntry {
  call: WorkspaceEvent<ToolCallPayload>;
  result: WorkspaceEvent<ToolResultPayload> | null;
}

export interface HumanBlock {
  type: "human";
  key: string;
  event: WorkspaceEvent<MessagePayload>;
  text: string;
  edited: boolean;
  deleted: boolean;
  attachments: AttachmentSummary[];
  queuedFor: string[];
  /** Recipients whose running turn can take the queued message now. */
  steerableFor: string[];
  awaitingRoute: boolean;
  cont: boolean;
}

export interface RunBlock {
  type: "run";
  key: string;
  runId: string | null;
  agentId: string;
  seq: number;
  ts: string;
  messages: WorkspaceEvent<MessagePayload>[];
  tools: ToolEntry[];
  toolSummary: ToolSummaryPayload | null;
  /** True on the run's last segment while the run is active. */
  live: boolean;
  status: RunStatus | null;
  cont: boolean;
  /** Set on the one segment that stands for a threaded run; its progress lives in the thread. */
  thread: ThreadInfo | null;
}

/** What the channel shows of a run whose progress messages and tools sit in a thread. */
export interface ThreadInfo {
  runId: string;
  /** Progress messages in the thread, not counting the final reply. */
  updates: number;
  tools: number;
  errors: number;
  /** The latest thread item, one line, for a live run. */
  preview: string | null;
}

/** One entry of a run's thread, in log order: a progress message or a run of consecutive tools. */
export type ThreadItem =
  | { type: "message"; key: string; event: WorkspaceEvent<MessagePayload> }
  | { type: "tools"; key: string; tools: ToolEntry[] };

export interface RoutingBlock {
  type: "routing";
  key: string;
  event: WorkspaceEvent<RoutingPayload>;
}

export interface RunEndBlock {
  type: "run_end";
  key: string;
  event: WorkspaceEvent<RunStatusPayload>;
}

export interface DividerBlock {
  type: "divider";
  key: string;
  variant: "reset" | "checkpoint";
  event: WorkspaceEvent;
}

export interface NoticeBlock {
  type: "notice";
  key: string;
  event: WorkspaceEvent;
}

/** Work the Everything agent handed to this channel. */
export interface DelegatedBlock {
  type: "delegated";
  key: string;
  event: WorkspaceEvent<MessagePayload>;
  queuedFor: string[];
}

export type Block = HumanBlock | DelegatedBlock | RunBlock | RoutingBlock | RunEndBlock | DividerBlock | NoticeBlock;

export interface RunState {
  status: RunStatus;
  agent_id: string;
}

const ACTIVE: ReadonlySet<RunStatus> = new Set(["queued", "starting", "running"]);
const TERMINAL: ReadonlySet<RunStatus> = new Set(["completed", "failed", "cancelled"]);
const NOTICE_KINDS = new Set([
  "member_added", "member_removed", "cwd_changed", "channel_changed", "delivery_cancelled", "delivery_steered", "system",
  "ownership_changed", "agent_transfer",
]);

function as<P>(event: WorkspaceEvent): WorkspaceEvent<P> {
  return event as unknown as WorkspaceEvent<P>;
}

export function sortedEvents(events: Record<number, WorkspaceEvent>): WorkspaceEvent[] {
  return Object.values(events).sort((a, b) => a.seq - b.seq);
}

function messageEdits(events: WorkspaceEvent[]) {
  const edits = new Map<number, { text?: string; deleted?: boolean }>();
  for (const event of events) {
    if (event.kind !== "message_edit") continue;
    const payload = event.payload as { target_seq: number; text?: string; deleted?: boolean };
    edits.set(payload.target_seq, { ...edits.get(payload.target_seq), ...payload });
  }
  return edits;
}

/** Only show a run's recorded trigger, and only if it is loaded and still visible. */
export function threadPrompt(events: WorkspaceEvent[], seq: number | undefined): string | null {
  if (seq === undefined) return null;
  const trigger = events.find((event) => event.seq === seq);
  if (!trigger || trigger.kind !== "message") return null;
  const edit = messageEdits(events).get(seq);
  return edit?.deleted ? null : edit?.text ?? as<MessagePayload>(trigger).payload.text;
}

export function buildTimeline(
  events: WorkspaceEvent[],
  runs: Record<string, RunState | undefined>,
  queue: QueueItem[] = [],
): Block[] {
  const edits = messageEdits(events);
  const queuedFor = new Map<number, string[]>();
  const steerableFor = new Map<number, string[]>();
  const awaitingRoute = new Set<number>();
  for (const item of queue) {
    if (item.state === "awaiting_route") awaitingRoute.add(item.event_seq);
    else if (item.agent_id) {
      queuedFor.set(item.event_seq, [...(queuedFor.get(item.event_seq) ?? []), item.agent_id]);
      if (item.steerable) steerableFor.set(item.event_seq, [...(steerableFor.get(item.event_seq) ?? []), item.agent_id]);
    }
  }

  const blocks: Block[] = [];
  const open = new Map<string, RunBlock>();
  const toolsById = new Map<string, ToolEntry>();
  const lastSegment = new Map<string, RunBlock>();
  const segments = new Map<string, RunBlock[]>();
  const terminal = new Map<string, RunStatusPayload>();

  const closeSegments = () => open.clear();

  const segmentFor = (event: WorkspaceEvent, agentId: string): RunBlock => {
    const key = event.run_id ?? `solo:${event.seq}`;
    let block = open.get(key);
    if (!block) {
      block = {
        type: "run",
        key: `run:${key}:${event.seq}`,
        runId: event.run_id,
        agentId,
        seq: event.seq,
        ts: event.ts,
        messages: [],
        tools: [],
        toolSummary: null,
        live: false,
        status: null,
        cont: false,
        thread: null,
      };
      open.set(key, block);
      blocks.push(block);
    }
    if (event.run_id) {
      lastSegment.set(event.run_id, block);
      const list = segments.get(event.run_id) ?? [];
      if (!list.includes(block)) segments.set(event.run_id, [...list, block]);
    }
    return block;
  };

  for (const event of events) {
    switch (event.kind) {
      case "message": {
        if (event.author_kind === "human") {
          closeSegments();
          const payload = event.payload as unknown as MessagePayload;
          const edit = edits.get(event.seq);
          blocks.push({
            type: "human",
            key: `msg:${event.seq}`,
            event: as<MessagePayload>(event),
            text: edit?.text ?? payload.text,
            edited: edit?.text !== undefined,
            deleted: edit?.deleted === true,
            attachments: payload.attachments ?? [],
            queuedFor: queuedFor.get(event.seq) ?? [],
            steerableFor: steerableFor.get(event.seq) ?? [],
            awaitingRoute: awaitingRoute.has(event.seq),
            cont: false,
          });
        } else if (event.author_kind === "everything") {
          closeSegments();
          blocks.push({ type: "delegated", key: `msg:${event.seq}`, event: as<MessagePayload>(event),
            queuedFor: queuedFor.get(event.seq) ?? [] });
        } else {
          segmentFor(event, event.author_id).messages.push(as<MessagePayload>(event));
        }
        break;
      }
      case "tool_summary": {
        segmentFor(event, event.author_id).toolSummary = event.payload as unknown as ToolSummaryPayload;
        break;
      }
      case "tool_call": {
        const entry: ToolEntry = { call: as<ToolCallPayload>(event), result: null };
        const id = (event.payload as unknown as ToolCallPayload).tool_call_id;
        if (id) toolsById.set(`${event.run_id}:${id}`, entry);
        segmentFor(event, event.author_id).tools.push(entry);
        break;
      }
      case "tool_result": {
        const id = (event.payload as unknown as ToolResultPayload).tool_call_id;
        const entry = toolsById.get(`${event.run_id}:${id}`);
        if (entry) entry.result = as<ToolResultPayload>(event);
        else segmentFor(event, event.author_id).tools.push({ call: syntheticCall(event), result: as<ToolResultPayload>(event) });
        break;
      }
      case "run_status": {
        const payload = event.payload as unknown as RunStatusPayload;
        if (event.run_id && TERMINAL.has(payload.status)) terminal.set(event.run_id, payload);
        if (payload.status === "failed" || payload.status === "cancelled") {
          if (payload.status === "failed" && event.run_id) dropEchoedFailure(lastSegment.get(event.run_id), payload);
          blocks.push({ type: "run_end", key: `end:${event.seq}`, event: as<RunStatusPayload>(event) });
        } else if (event.run_id && !lastSegment.has(event.run_id) && ACTIVE.has(payload.status)) {
          // A run with no output yet still shows its working header here.
          segmentFor(event, payload.agent_id);
        }
        break;
      }
      case "routing_decision": {
        const payload = event.payload as unknown as RoutingPayload;
        // A handed-over task names its agent itself.
        if ((payload.reason_code === "primary" || payload.reason_code === "everything") && payload.agents.length) break;
        blocks.push({ type: "routing", key: `route:${event.seq}`, event: as<RoutingPayload>(event) });
        break;
      }
      case "context_reset":
        closeSegments();
        blocks.push({ type: "divider", key: `div:${event.seq}`, variant: "reset", event });
        break;
      case "context_checkpoint":
        blocks.push({ type: "divider", key: `div:${event.seq}`, variant: "checkpoint", event });
        break;
      default:
        if (!NOTICE_KINDS.has(event.kind)) break;
        // Back-to-back handoff toggles collapse into the setting that stuck.
        if (isHandoffToggle(event)) {
          const previous = blocks.at(-1);
          if (previous?.type === "notice" && isHandoffToggle(previous.event)) blocks.pop();
        }
        blocks.push({ type: "notice", key: `note:${event.seq}`, event });
    }
  }

  // Mark the live segment of each active run, then drop empty finished ones.
  for (const [runId, block] of lastSegment) {
    const run = runs[runId];
    block.status = run?.status ?? null;
    block.live = run ? ACTIVE.has(run.status) : false;
  }
  for (const [runId, list] of segments) {
    const last = lastSegment.get(runId)!;
    const end = terminal.get(runId);
    // Live runs and runs whose end names a final reply keep their progress in a thread.
    // Older runs logged without `final_seq` stay inline, since nothing says which reply is final.
    if (last.live || (end !== undefined && end.final_seq !== undefined)) threadRun(runId, list, last, end?.final_seq ?? null);
  }
  const visible = blocks.filter((block) =>
    block.type !== "run" || block.live || block.messages.length > 0 || block.tools.length > 0
      || block.toolSummary !== null || block.thread !== null);

  // Consecutive blocks from the same speaker drop the header.
  for (let index = 1; index < visible.length; index++) {
    const previous = visible[index - 1];
    const block = visible[index];
    if (block.type === "human" && previous.type === "human" && !previous.deleted) block.cont = true;
    if (block.type === "run" && previous.type === "run" && previous.agentId === block.agentId
        && previous.runId === block.runId) block.cont = true;
  }
  return visible;
}

/**
 * Folds a run into one channel block: the final reply (if any) stays in the
 * channel, and progress messages and tools move to the run's thread.
 */
function threadRun(runId: string, list: RunBlock[], last: RunBlock, finalSeq: number | null) {
  const messages = list.flatMap((segment) => segment.messages);
  const tools = list.flatMap((segment) => segment.tools);
  const summary = list.map((segment) => segment.toolSummary).find((value) => value !== null) ?? null;
  const final = finalSeq === null ? undefined : messages.find((message) => message.seq === finalSeq);
  const anchor = final ? list.find((segment) => segment.messages.includes(final))! : last;
  for (const segment of list) {
    segment.messages = [];
    segment.tools = [];
    segment.toolSummary = null;
  }
  anchor.messages = final ? [final] : [];
  anchor.toolSummary = summary;
  anchor.live = last.live;
  anchor.status = last.status;
  const progress = messages.filter((message) => message !== final);
  const latest = [
    ...progress.map((message) => ({ seq: message.seq, text: firstLine(message.payload.text) })),
    ...tools.map((entry) => ({ seq: entry.call.seq, text: toolPreview(entry.call.payload) })),
  ].sort((a, b) => a.seq - b.seq).at(-1);
  if (progress.length > 0 || tools.length > 0 || anchor.live) {
    anchor.thread = {
      runId,
      updates: progress.length,
      tools: tools.length,
      errors: tools.filter((entry) => entry.result?.payload.is_error).length,
      preview: latest?.text ?? null,
    };
  }
}

/**
 * A run's thread: its progress messages and tools in log order, consecutive tools grouped.
 * The final reply lives in the channel only, so the thread leaves it out.
 */
export function buildThread(events: WorkspaceEvent[], runId: string): { items: ThreadItem[]; agentId: string | null } {
  const items: ThreadItem[] = [];
  const toolsById = new Map<string, ToolEntry>();
  let agentId: string | null = null;
  let finalSeq: number | null = null;
  for (const event of events) {
    if (event.run_id !== runId) continue;
    if (event.kind === "message" && event.author_kind === "agent") {
      agentId = event.author_id;
      items.push({ type: "message", key: `m:${event.seq}`, event: as<MessagePayload>(event) });
    } else if (event.kind === "tool_call" || event.kind === "tool_result") {
      agentId = event.author_id;
      const id = (event.payload as unknown as ToolCallPayload).tool_call_id;
      const existing = id ? toolsById.get(id) : undefined;
      if (event.kind === "tool_result" && existing) {
        existing.result = as<ToolResultPayload>(event);
        continue;
      }
      const entry: ToolEntry = event.kind === "tool_call"
        ? { call: as<ToolCallPayload>(event), result: null }
        : { call: syntheticCall(event), result: as<ToolResultPayload>(event) };
      if (id && event.kind === "tool_call") toolsById.set(id, entry);
      const previous = items.at(-1);
      if (previous?.type === "tools") previous.tools.push(entry);
      else items.push({ type: "tools", key: `t:${event.seq}`, tools: [entry] });
    } else if (event.kind === "run_status") {
      const payload = event.payload as unknown as RunStatusPayload;
      agentId ??= payload.agent_id;
      if (TERMINAL.has(payload.status) && payload.final_seq != null) finalSeq = payload.final_seq;
    }
  }
  return {
    items: finalSeq === null ? items : items.filter((item) => item.type !== "message" || item.event.seq !== finalSeq),
    agentId,
  };
}

/** Whether a run is still queued or working. */
export function runIsActive(status: RunStatus | undefined): boolean {
  return status !== undefined && ACTIVE.has(status);
}

/** "3 updates · 12 tools", leaving out a zero part. */
export function threadCounts(updates: number, tools: number): string {
  const parts = [
    updates ? `${updates} ${updates === 1 ? "update" : "updates"}` : "",
    tools ? `${tools} ${tools === 1 ? "tool" : "tools"}` : "",
  ].filter(Boolean);
  return parts.join(" · ");
}

/** The last non-empty line of streaming text, for a one-line preview. */
export function lastLine(text: string): string {
  return text.trim().split("\n").reverse().find((line) => line.trim())?.trim() ?? "";
}

function firstLine(text: string): string {
  return text.trim().split("\n").find((line) => line.trim())?.trim() ?? "";
}

function toolPreview(call: ToolCallPayload): string {
  return call.summary ? `${toolName(call)} · ${call.summary}` : toolName(call);
}

function isHandoffToggle(event: WorkspaceEvent): boolean {
  return event.kind === "channel_changed" && (event.payload as { allow_handoff?: boolean }).allow_handoff !== undefined;
}

/** A CLI that prints its error as a message and then fails says it twice; the failure line keeps it. */
function dropEchoedFailure(segment: RunBlock | undefined, payload: RunStatusPayload) {
  const failure = payload.text ?? payload.error?.message;
  const last = segment?.messages.at(-1);
  const text = last?.payload.text.trim();
  if (failure && text && failure.includes(text)) segment!.messages.pop();
}

function syntheticCall(event: WorkspaceEvent): WorkspaceEvent<ToolCallPayload> {
  const payload = event.payload as unknown as ToolResultPayload;
  return { ...event, kind: "tool_call", payload: { tool_call_id: payload.tool_call_id, tool: "tool", label: "Tool" } };
}

/** Display name for a tool row: Bash, Read, Edit. */
export function toolName(call: ToolCallPayload): string {
  const raw = call.label || call.tool || call.name || "tool";
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

/** Group summary: "ran 3 tools", "read · edit · bash", errors and total duration. */
export function toolGroupSummary(tools: ToolEntry[]) {
  const names: string[] = [];
  const counts = new Map<string, number>();
  for (const entry of tools) {
    const name = (entry.call.payload.tool || entry.call.payload.label || entry.call.payload.name || "tool").toLowerCase();
    if (!counts.has(name)) names.push(name);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const errors = tools.filter((entry) => entry.result?.payload.is_error).length;
  const pending = tools.filter((entry) => !entry.result).length;
  const durationMs = tools.reduce((sum, entry) => sum + (entry.result?.payload.duration_ms ?? 0), 0);
  return {
    count: tools.length,
    parts: names.map((name) => (counts.get(name)! > 1 ? `${name} ×${counts.get(name)}` : name)),
    errors,
    pending,
    durationMs,
  };
}
