import type {
  AttachmentSummary, EverythingActions, EverythingActivity, EverythingLiveTask, EverythingResponsePayload, EverythingTaskPayload,
  EverythingTiming, MessagePayload, QueueItem, RunStatusPayload, Weekday, WorkspaceEvent,
} from "../api/types";
import { clockTime } from "./format";

/**
 * Turns the Everything log into a text-message conversation: bubbles, time
 * breaks and failures. Its working notes (inbox entries, task updates, runs)
 * never become items; tasks and answers attach to the bubble they belong to.
 * Pure, so it is unit tested.
 */

/** Seen means the agent's run has started on the message, not just that it was handed over. */
export type Receipt = { state: "delivered" } | { state: "seen"; ts: string };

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
  /** Shown under the person's latest message in each state; null where it isn't shown or known. */
  receipt: Receipt | null;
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
  | { type: "failed"; key: string; seq: number; text: string; /** What it was doing, when it wasn't answering the person. */ during: "check-up" | "repeating work" | null };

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
  const receipts = new Map<number, Receipt>([...queued].map((seq) => [seq, { state: "delivered" }]));
  const pickedUp = new Map<string, number[]>();
  const unasked = new Map<number, "check-up" | "repeating work">();
  const seen = (seq: number, ts: string) => {
    if (receipts.get(seq)?.state !== "seen") receipts.set(seq, { state: "seen", ts });
  };
  for (const event of events) {
    if (event.kind === "message_edit") {
      const edit = event.payload as { target_seq: number; text?: string; deleted?: boolean };
      edits.set(edit.target_seq, { ...edits.get(edit.target_seq), ...edit });
    } else if (event.kind === "everything_task") {
      const task = event.payload as unknown as EverythingTaskPayload;
      latest.set(task.task_id, task);
    } else if (event.kind === "everything_inbox") {
      const { type } = event.payload as unknown as InboxPayload;
      if (type === "check_up") unasked.set(event.seq, "check-up");
      else if (type === "scheduled") unasked.set(event.seq, "repeating work");
    } else if (event.kind === "everything_response") {
      const response = event.payload as unknown as EverythingResponsePayload;
      responses.set(responseKey(response.target_seq, response.proposal_id), response);
    } else if (event.kind === "run_status") {
      const run = event.payload as unknown as RunStatusPayload;
      if (run.delivery_seqs) {
        pickedUp.set(run.run_id, run.delivery_seqs);
        for (const seq of run.delivery_seqs) receipts.set(seq, { state: "delivered" });
      } else if (run.status === "running" || run.status === "completed") {
        for (const seq of pickedUp.get(run.run_id) ?? []) seen(seq, event.ts);
      }
    } else if (event.kind === "delivery_steered") {
      seen((event.payload as { target_seq: number }).target_seq, event.ts);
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
      queued: queued.has(event.seq), receipt: side === "me" ? receipts.get(event.seq) ?? null : null, via: null, actions: null, first: true, last: true, ...rest,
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
        const started = pickedUp.get(run.run_id) ?? [];
        // A turn that also answers the person, or reports on work, counts as a reply.
        const during = started.length && started.every((seq) => unasked.get(seq) === unasked.get(started[0])) ? unasked.get(started[0]) ?? null : null;
        if (run.status === "failed") {
          items.push({ type: "failed", key: `end:${event.seq}`, seq: event.seq, text: run.text ?? run.error?.message ?? "The harness reported an error.", during });
        } else if (run.status === "cancelled" && during !== "check-up") items.push({ type: "stopped", key: `end:${event.seq}`, seq: event.seq });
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
  // One receipt per state is enough, as in messaging apps. Waiting messages keep theirs, next to Cancel.
  const shown = new Set<Receipt["state"]>();
  for (const item of [...items].reverse()) {
    if (item.type !== "bubble" || !item.receipt) continue;
    const { state } = item.receipt;
    if (!item.queued && (shown.has(state) || (state === "delivered" && shown.has("seen")))) item.receipt = null;
    shown.add(state);
  }
  return { items, tasks, responses, answers };
}

/** How long each line of a phase stays before the next one, in milliseconds. */
export const ACTIVITY_STEP_MS = 4000;

/** What to say beside the typing dots. Later lines only show that a long step is still going. */
export function activityLines({ phase, channel_name: channel }: EverythingActivity, hasChannels: boolean): string[] {
  switch (phase) {
    case "thinking":
      return ["Working on it", ...(hasChannels ? ["Looking through your channels"] : []), "Still on it"];
    case "reading":
      return [`Reading ${channel ?? "the update"}`, "Still on it"];
    case "looking":
      return [`Looking in ${channel ?? "your apps"}`, "Still on it"];
    case "retrying":
      return ["Trying another way", "Still on it"];
    case "writing":
      return ["Writing"];
    case "delegating":
      return ["Handing it over"];
    case "summarizing":
      return ["Asking for a fresh summary"];
    case "asking":
      return ["Writing you a question"];
    case "proposing":
      return ["Putting a proposal together"];
    case "scheduling":
      return ["Setting the schedule"];
  }
}

const WEEKDAYS: Record<Weekday, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };

/** When work repeats: "Every day at 09:00", "Weekdays at 09:00", "Mon, Fri at 18:30". */
export function repeats({ days, time }: EverythingTiming): string {
  const named = days.join();
  const when = days.length === 7 ? "Every day" : named === "mon,tue,wed,thu,fri" ? "Weekdays" : named === "sat,sun" ? "Weekends"
    : days.map((day) => WEEKDAYS[day]).join(", ");
  return `${when} at ${time}`;
}

/** The coming turn: "today 18:30", "tomorrow 09:00", "Mon 09:00". It never is more than a week away. */
export function comingTime(value: string, now = Date.now()): string {
  const date = new Date(value);
  const midnight = (moment: Date) => new Date(moment.getFullYear(), moment.getMonth(), moment.getDate()).getTime();
  const days = Math.round((midnight(date) - midnight(new Date(now))) / 86_400_000);
  const day = days <= 0 ? "today" : days === 1 ? "tomorrow"
    : date.toLocaleDateString(undefined, days < 7 ? { weekday: "short" } : { day: "numeric", month: "short" });
  return `${day} ${clockTime(value)}`;
}

/** A tool's argument name as a label: `recipient_email` becomes "Recipient email". */
export function fieldLabel(name: string): string {
  const words = name.replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : name;
}

/** Everything a tool is given, in full: the person approves exactly this. */
export function fieldText(value: unknown): string {
  if (typeof value === "string") return value || "(empty)";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (value === null || value === undefined) return "(empty)";
  if (Array.isArray(value) && value.every((item) => typeof item === "string" || typeof item === "number")) return value.join(", ") || "(none)";
  return typeof value === "number" ? String(value) : JSON.stringify(value, null, 2);
}

export interface TaskView {
  state: "working" | "queued" | "success" | "failed" | "stopped";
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
      return { state: "stopped", label: "Stopped", detail: task.error, agentIds: fallback };
  }
}
