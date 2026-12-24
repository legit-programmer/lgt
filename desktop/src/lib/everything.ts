import type {
  AttachmentSummary, EverythingActions, EverythingLiveTask, EverythingResponsePayload, EverythingTaskPayload,
  MessagePayload, QueueItem, RunStatusPayload, WorkspaceEvent,
} from "../api/types";

/**
 * Turns the Everything log into a text-message conversation: bubbles, time
 * breaks and failures. Its working notes (inbox entries, task updates, runs)
 * never become items; tasks and answers attach to the bubble they belong to.
 * Pure, so it is unit tested.
 */

export interface BubbleItem {
  type: "bubble";
  key: string;
  seq: number;
  side: "me" | "them";
  event: WorkspaceEvent<MessagePayload>;
  text: string;
  edited: boolean;
  attachments: AttachmentSummary[];
  queued: boolean;
  /** Where the person wrote this, when they mentioned Everything in another conversation. */
  via: { channelId: string; name: string; seq: number } | null;
  actions: EverythingActions | null;
  /** Position within a run of bubbles from one side. */
  first: boolean;
  last: boolean;
}

export type ChatItem =
  | BubbleItem
  | { type: "time"; key: string; ts: string }
  | { type: "reset"; key: string; ts: string }
  | { type: "stopped"; key: string; seq: number }
  | { type: "failed"; key: string; seq: number; text: string };

export interface Chat {
  items: ChatItem[];
  /** The latest state of every task, by each message that started or continued it. */
  tasks: Map<number, EverythingTaskPayload[]>;
  responses: Map<string, EverythingResponsePayload>;
  answers: Map<number, string>;
}

/** A new time label after this much silence, as messaging apps do. */
const TIME_GAP_MS = 60 * 60 * 1000;
/** Bubbles further apart than this don't join into one group. */
const GROUP_GAP_MS = 5 * 60 * 1000;

export const responseKey = (seq: number, proposalId: string) => `${seq}:${proposalId}`;

interface InboxPayload {
  type: string;
  text: string;
  channel_id?: string;
  channel_name?: string;
  seq?: number;
}

export function buildChat(events: WorkspaceEvent[], queue: QueueItem[] = []): Chat {
  const queued = new Set(queue.map((item) => item.event_seq));
  const edits = new Map<number, { text?: string; deleted?: boolean }>();
  const latest = new Map<string, EverythingTaskPayload>();
  const responses = new Map<string, EverythingResponsePayload>();
  const answers = new Map<number, string>();
  for (const event of events) {
    if (event.kind === "message_edit") {
      const edit = event.payload as { target_seq: number; text?: string; deleted?: boolean };
      edits.set(edit.target_seq, { ...edits.get(edit.target_seq), ...edit });
    } else if (event.kind === "everything_task") {
      const task = event.payload as unknown as EverythingTaskPayload;
      latest.set(task.task_id, task);
    } else if (event.kind === "everything_response") {
      const response = event.payload as unknown as EverythingResponsePayload;
      responses.set(responseKey(response.target_seq, response.proposal_id), response);
    } else if (event.kind === "message") {
      const payload = event.payload as unknown as MessagePayload;
      if (payload.answers_seq !== undefined) answers.set(payload.answers_seq, payload.text);
    }
  }

  const items: ChatItem[] = [];
  let lastTs: number | null = null;
  const mark = (event: WorkspaceEvent) => {
    const ts = Date.parse(event.ts);
    if (lastTs === null || ts - lastTs > TIME_GAP_MS) items.push({ type: "time", key: `time:${event.seq}`, ts: event.ts });
    lastTs = ts;
  };
  const bubble = (event: WorkspaceEvent, side: "me" | "them", rest: Partial<BubbleItem> = {}) => {
    mark(event);
    const payload = event.payload as unknown as MessagePayload;
    const edit = edits.get(event.seq);
    items.push({
      type: "bubble", key: `msg:${event.seq}`, seq: event.seq, side, event: event as unknown as WorkspaceEvent<MessagePayload>,
      text: edit?.text ?? payload.text, edited: edit?.text !== undefined, attachments: payload.attachments ?? [],
      queued: queued.has(event.seq), via: null, actions: null, first: true, last: true, ...rest,
    });
  };

  for (const event of events) {
    switch (event.kind) {
      case "message":
        if (edits.get(event.seq)?.deleted) break;
        if (event.author_kind === "human") bubble(event, "me");
        else bubble(event, "them", { queued: false, actions: (event.payload as unknown as MessagePayload).everything ?? null });
        break;
      case "everything_inbox": {
        const inbox = event.payload as unknown as InboxPayload;
        if (inbox.type !== "mention" || !inbox.channel_id) break;
        bubble(event, "me", { queued: false, via: { channelId: inbox.channel_id, name: inbox.channel_name ?? "another conversation", seq: inbox.seq ?? 0 } });
        break;
      }
      case "run_status": {
        const run = event.payload as unknown as RunStatusPayload;
        if (run.status === "failed") {
          items.push({ type: "failed", key: `end:${event.seq}`, seq: event.seq, text: run.text ?? run.error?.message ?? "The harness reported an error." });
        } else if (run.status === "cancelled") items.push({ type: "stopped", key: `end:${event.seq}`, seq: event.seq });
        break;
      }
      case "context_reset":
        items.push({ type: "reset", key: `reset:${event.seq}`, ts: event.ts });
    }
  }

  const tasks = new Map<number, EverythingTaskPayload[]>();
  const attach = (seq: number, task: EverythingTaskPayload | undefined) => {
    const known = tasks.get(seq) ?? [];
    if (task && !known.includes(task)) tasks.set(seq, [...known, task]);
  };
  // An approved proposal's first task is logged later, against the message that proposed it.
  for (const task of latest.values()) attach(task.source_seq, task);
  for (const event of events) {
    if (event.kind !== "message") continue;
    for (const { task_id } of (event.payload as unknown as MessagePayload).everything?.tasks ?? []) attach(event.seq, latest.get(task_id));
  }

  for (let index = 1; index < items.length; index++) {
    const previous = items[index - 1];
    const item = items[index];
    if (previous.type !== "bubble" || item.type !== "bubble" || previous.side !== item.side || previous.via || item.via) continue;
    if (previous.actions || tasks.has(previous.seq)) continue;
    if (Date.parse(item.event.ts) - Date.parse(previous.event.ts) > GROUP_GAP_MS) continue;
    previous.last = false;
    item.first = false;
  }
  return { items, tasks, responses, answers };
}

export interface TaskView {
  state: "working" | "queued" | "success" | "failed" | "idle";
  label: string;
  /** What is happening now, or why it failed. */
  detail: string | null;
  agentIds: string[];
}

/** A task's status line: the open-task frame while it runs, then its last logged status. */
export function taskView(task: EverythingTaskPayload, live: EverythingLiveTask | undefined): TaskView {
  const status = live?.status ?? task.status;
  const busy = live?.agents.filter((agent) => agent.status !== "queued") ?? [];
  const waiting = live?.agents.filter((agent) => agent.status === "queued") ?? [];
  const agentIds = [...new Set((busy.length ? busy : waiting).map((agent) => agent.agent_id))];
  const fallback = agentIds.length ? agentIds : task.agent_id ? [task.agent_id] : [];
  switch (status) {
    case "pending":
      return { state: "queued", label: "Handing over", detail: null, agentIds: fallback };
    case "running":
      return busy.length || !live
        ? { state: "working", label: "Working", detail: busy.map((agent) => agent.activity).find((text) => !!text) ?? null, agentIds: fallback }
        : { state: "queued", label: "Waiting for its turn", detail: null, agentIds: fallback };
    case "finished":
      return { state: "success", label: "Done", detail: null, agentIds: fallback };
    case "failed":
      return { state: "failed", label: "Failed", detail: task.error, agentIds: fallback };
    case "cancelled":
      return { state: "idle", label: "Stopped", detail: null, agentIds: fallback };
  }
}
