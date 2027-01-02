import { useUi } from "./ui";
import { create } from "zustand";
import { api, ApiError } from "../api/client";
import type {
  Agent, AgentStatus, ChannelSummary, ContextStats, HarnessLimits, Profile, QueueItem,
  RunStatus, RunStatusPayload, ServerFrame, UsageRow, SavedMessage, WorkspaceEvent, WorkspaceSettings, FinishedWork, EverythingState, ConnectionsState,
} from "../api/types";

export type Connection = "connecting" | "open" | "reconnecting" | "unreachable";

export interface Timeline {
  events: Record<number, WorkspaceEvent>;
  /** Lowest loaded seq; older pages load before it. */
  oldestSeq: number | null;
  hasOlder: boolean;
  loading: boolean;
  /** The latest page never arrived, so the history isn't loaded yet. */
  failed?: boolean;
}

export interface RunInfo {
  run_id: string;
  channel_id: string;
  agent_id: string;
  status: RunStatus;
  started_at: string | null;
  ended_at: string | null;
  duration_ms: number | null;
}

export interface Toast {
  id: number;
  message: string;
  /** Errors by default; "info" confirms a completed action. */
  tone?: "info";
}

const TERMINAL: ReadonlySet<RunStatus> = new Set(["completed", "failed", "cancelled"]);
const PAGE = 100;

interface WorkspaceState {
  connection: Connection;
  ready: boolean;
  bootError: string | null;
  lastEventId: number | null;

  me: Profile | null;
  /** Workspace preferences from the workspace_settings frame; null until the server sends them. */
  workspaceSettings: WorkspaceSettings | null;
  finishedWork: FinishedWork | null;
  /** Everything's settings, connected channels and open tasks; null until the server sends them. */
  everything: EverythingState | null;
  /** Services connected through Composio; null until the server sends them. */
  connections: ConnectionsState | null;
  /** Null until the socket supplies current, authorized bookmarks. */
  savedMessages: SavedMessage[] | null;
  agents: Record<string, Agent>;
  statuses: Record<string, AgentStatus>;
  channels: Record<string, ChannelSummary>;
  timelines: Record<string, Timeline>;
  partials: Record<string, { channel_id: string; text: string }>;
  runs: Record<string, RunInfo>;
  queues: Record<string, QueueItem[]>;
  contexts: Record<string, ContextStats>;
  usage: UsageRow[];
  limits: Record<string, HarnessLimits | null>;
  artefactRevision: number;
  toasts: Toast[];

  boot(): Promise<void>;
  applyFrame(frame: ServerFrame): void;
  loadTimeline(channelId: string, force?: boolean): Promise<void>;
  loadOlder(channelId: string): Promise<void>;
  loadAround(channelId: string, seq: number): Promise<void>;
  refreshSummaries(): Promise<void>;
  upsertAgent(agent: Agent): void;
  setConnection(connection: Connection): void;
  toast(message: string, tone?: "info"): void;
  dismissToast(id: number): void;
}

export const contextKey = (channelId: string, agentId: string) => `${channelId}:${agentId}`;

function emptyTimeline(): Timeline {
  return { events: {}, oldestSeq: null, hasOlder: true, loading: false };
}

function mergeEvents(timeline: Timeline, events: WorkspaceEvent[], older: boolean): Timeline {
  const merged = { ...timeline.events };
  for (const event of events) merged[event.seq] = event;
  const seqs = events.map((e) => e.seq);
  const lowest = seqs.length ? Math.min(...seqs) : null;
  const oldestSeq = lowest === null ? timeline.oldestSeq
    : timeline.oldestSeq === null ? lowest : Math.min(timeline.oldestSeq, lowest);
  return {
    ...timeline,
    events: merged,
    oldestSeq,
    hasOlder: older ? events.length >= PAGE : timeline.hasOlder,
  };
}

function runFromEvent(event: WorkspaceEvent): RunInfo | null {
  if (event.kind !== "run_status" || !event.run_id) return null;
  const payload = event.payload as unknown as RunStatusPayload;
  return {
    run_id: event.run_id,
    channel_id: event.channel_id,
    agent_id: payload.agent_id,
    status: payload.status,
    started_at: payload.started_at ?? null,
    ended_at: payload.ended_at ?? null,
    duration_ms: payload.duration_ms ?? null,
  };
}

let toastId = 0;

export const useWorkspace = create<WorkspaceState>((set, get) => ({
  connection: "connecting",
  ready: false,
  bootError: null,
  lastEventId: null,
  me: null,
  workspaceSettings: null,
  finishedWork: null,
  everything: null,
  connections: null,
  savedMessages: null,
  agents: {},
  statuses: {},
  channels: {},
  timelines: {},
  partials: {},
  runs: {},
  queues: {},
  contexts: {},
  usage: [],
  limits: {},
  toasts: [],

  async boot() {
    set({ savedMessages: null });
    try {
      const [agents, channels, statuses, me] = await Promise.all([
        api.agents(), api.channels(), api.agentStatuses(), api.me(),
      ]);
      set({
        agents: Object.fromEntries(agents.map((a) => [a.agent_id, a])),
        channels: Object.fromEntries(channels.map((c) => [c.channel_id, c])),
        statuses: Object.fromEntries(statuses.map((s) => [s.agent_id, s])),
        me,
        ready: true,
        bootError: null,
      });
    } catch (error) {
      set({ bootError: error instanceof ApiError ? error.message : String(error) });
      throw error;
    }
  },

  artefactRevision: 0,

  applyFrame(frame) {
    switch (frame.type) {
      case "artefact_open": {
        set((state) => ({ artefactRevision: state.artefactRevision + 1 }));
        const ui = useUi.getState();
        if (ui.view.kind === "channel" && ui.view.channelId === frame.channel_id
            && get().channels[frame.channel_id]?.cwd === frame.artefact.cwd) {
          ui.openArtefact(frame.channel_id, frame.artefact.cwd, frame.artefact.path);
        } else {
          get().toast(`Artefact ready: ${frame.artefact.name}`, "info");
        }
        return;
      }
      case "event": {
        const event = frame.event;
        if (event.kind === "artefact_changed" && event.id > (get().lastEventId ?? 0)) {
          set((state) => ({ artefactRevision: state.artefactRevision + 1 }));
          const ui = useUi.getState();
          const selected = ui.selectedArtefact;
          if (selected?.channelId === event.channel_id && selected.cwd === event.payload.cwd
              && selected.path === event.payload.path) {
            if (typeof event.payload.new_path === "string") {
              // Preserve visibility; a rename notification does not steal focus.
              useUi.setState({ selectedArtefact: { ...selected, path: event.payload.new_path } });
            } else ui.clearArtefact();
          }
        }
        set((state) => {
          const next: Partial<WorkspaceState> = { lastEventId: Math.max(state.lastEventId ?? 0, event.id) };
          const timeline = state.timelines[event.channel_id];
          if (timeline) {
            next.timelines = { ...state.timelines, [event.channel_id]: mergeEvents(timeline, [event], false) };
          }
          const run = runFromEvent(event);
          if (run) {
            next.runs = { ...state.runs, [run.run_id]: { ...state.runs[run.run_id], ...run } };
            if (TERMINAL.has(run.status) && state.partials[run.run_id]) {
              const partials = { ...state.partials };
              delete partials[run.run_id];
              next.partials = partials;
            }
          }
          // The backend clears a run's partial text when it commits a message.
          if (event.kind === "message" && event.run_id && state.partials[event.run_id]) {
            const partials = { ...(next.partials ?? state.partials) };
            delete partials[event.run_id];
            next.partials = partials;
          }
          return next;
        });
        return;
      }
      case "delta":
        set((state) => ({
          partials: {
            ...state.partials,
            [frame.run_id]: {
              channel_id: frame.channel_id,
              text: (state.partials[frame.run_id]?.text ?? "") + frame.text,
            },
          },
        }));
        return;
      case "partial_snapshot":
        set((state) => ({
          partials: { ...state.partials, [frame.run_id]: { channel_id: frame.channel_id, text: frame.text } },
        }));
        return;
      case "queue":
        set((state) => ({ queues: { ...state.queues, [frame.channel_id]: frame.items } }));
        return;
      case "channel_summary": {
        const { type: _type, ...summary } = frame;
        set((state) => ({ channels: { ...state.channels, [summary.channel_id]: summary } }));
        return;
      }
      case "agent_status": {
        const { type: _type, ...status } = frame;
        set((state) => {
          const runs = { ...state.runs };
          for (const active of status.active_runs) {
            const known = runs[active.run_id];
            runs[active.run_id] = {
              run_id: active.run_id,
              channel_id: active.channel_id,
              agent_id: status.agent_id,
              status: known?.status ?? "running",
              started_at: active.started_at ?? known?.started_at ?? null,
              ended_at: null,
              duration_ms: null,
            };
          }
          return { statuses: { ...state.statuses, [status.agent_id]: status }, runs };
        });
        return;
      }
      case "context": {
        const { type: _type, ...stats } = frame;
        set((state) => ({ contexts: { ...state.contexts, [contextKey(stats.channel_id, stats.agent_id)]: stats } }));
        return;
      }
      case "usage":
        if (frame.totals && frame.group_by === "agent") set({ usage: frame.totals });
        return;
      case "harness_limits":
        set((state) => ({ limits: { ...state.limits, [frame.harness]: frame.limits } }));
        return;
      case "me": {
        const { type: _type, ...profile } = frame;
        set({ me: profile });
        return;
      }
      case "finished_work": {
        const { type: _type, ...finishedWork } = frame;
        set({ finishedWork });
        return;
      }
      case "everything": {
        const { type: _type, ...everything } = frame;
        set({ everything });
        return;
      }
      case "connections": {
        const { type: _type, ...connections } = frame;
        set({ connections });
        return;
      }
      case "saved_messages":
        set({ savedMessages: frame.items });
        return;
      case "workspace_settings": {
        const { type: _type, ...workspaceSettings } = frame;
        set({ workspaceSettings });
        return;
      }
      case "agent": {
        const { type: _type, ...agent } = frame;
        get().upsertAgent(agent);
        return;
      }
      case "cursor":
        set({ lastEventId: frame.last_id });
        // A timeline may have loaded before the socket subscribed. Refresh its
        // latest page after the head is established to close that startup gap.
        for (const channelId of Object.keys(get().timelines)) {
          const view = useUi.getState().view;
          void get().loadTimeline(channelId, true).then(() => {
            if (view.kind === "channel" && view.channelId === channelId && view.anchorSeq !== undefined)
              return get().loadAround(channelId, view.anchorSeq);
          });
        }
        return;
      case "resync":
        set({ savedMessages: null });
        if (frame.last_id !== undefined) set({ lastEventId: frame.last_id });
        void get().refreshSummaries();
        for (const channelId of frame.channels) {
          if (get().timelines[channelId]) {
            const view = useUi.getState().view;
            void get().loadTimeline(channelId, true).then(() => {
              if (view.kind === "channel" && view.channelId === channelId && view.anchorSeq !== undefined)
                return get().loadAround(channelId, view.anchorSeq);
            });
          }
        }
        return;
      case "error":
        get().toast(frame.error.message);
        return;
    }
  },

  async loadTimeline(channelId, force = false) {
    const existing = get().timelines[channelId];
    if (existing && !force && (existing.loading || !existing.failed)) return;
    set((state) => ({
      timelines: { ...state.timelines, [channelId]: { ...(force ? emptyTimeline() : existing ?? emptyTimeline()), loading: true } },
    }));
    try {
      const events = await api.events(channelId, { limit: PAGE });
      set((state) => {
        const timeline = mergeEvents(state.timelines[channelId] ?? emptyTimeline(), events, true);
        const runs = { ...state.runs };
        for (const event of events) {
          const run = runFromEvent(event);
          if (run) runs[run.run_id] = { ...runs[run.run_id], ...run };
        }
        return { timelines: { ...state.timelines, [channelId]: { ...timeline, loading: false, failed: false } }, runs };
      });
    } catch (error) {
      set((state) => ({
        timelines: { ...state.timelines, [channelId]: { ...(state.timelines[channelId] ?? emptyTimeline()), loading: false, failed: true } },
      }));
      get().toast(error instanceof Error ? error.message : String(error));
    }
  },

  async loadOlder(channelId) {
    const timeline = get().timelines[channelId];
    if (!timeline || timeline.loading || !timeline.hasOlder || timeline.oldestSeq === null) return;
    if (timeline.oldestSeq <= 1) {
      set((state) => ({ timelines: { ...state.timelines, [channelId]: { ...timeline, hasOlder: false } } }));
      return;
    }
    set((state) => ({ timelines: { ...state.timelines, [channelId]: { ...timeline, loading: true } } }));
    try {
      const events = await api.events(channelId, { before_seq: timeline.oldestSeq, limit: PAGE });
      set((state) => {
        const current = state.timelines[channelId] ?? emptyTimeline();
        const merged = mergeEvents(current, events, true);
        const pageRuns: Record<string, RunInfo> = {};
        for (const event of events) {
          const run = runFromEvent(event);
          if (run) pageRuns[run.run_id] = run;
        }
        // The page is ascending, but already loaded or live statuses are newer.
        const runs = { ...pageRuns, ...state.runs };
        return { timelines: { ...state.timelines, [channelId]: { ...merged, loading: false } }, runs };
      });
    } catch (error) {
      // Live events may have arrived while the older page was loading.
      set((state) => ({
        timelines: { ...state.timelines, [channelId]: { ...(state.timelines[channelId] ?? emptyTimeline()), loading: false } },
      }));
      get().toast(error instanceof Error ? error.message : String(error));
    }
  },

  async loadAround(channelId, seq) {
    await get().loadTimeline(channelId);
    // A Finished work result can be older than the previous fixed 50-page
    // limit. Keep paging while each request makes progress, but stop on
    // failure (loadOlder reports it) rather than issuing repeated requests.
    for (;;) {
      const timeline = get().timelines[channelId];
      if (!timeline) return;
      if (timeline.loading) {
        await new Promise<void>((resolve) => {
          const unsub = useWorkspace.subscribe((state) => {
            if (!state.timelines[channelId]?.loading) { unsub(); resolve(); }
          });
        });
        continue;
      }
      if (timeline.oldestSeq === null || timeline.oldestSeq <= seq || !timeline.hasOlder) return;
      await get().loadOlder(channelId);
      const oldest = get().timelines[channelId]?.oldestSeq;
      if (oldest == null || oldest >= timeline.oldestSeq) return;
    }
  },

  async refreshSummaries() {
    try {
      const [channels, statuses] = await Promise.all([api.channels(), api.agentStatuses()]);
      set({
        channels: Object.fromEntries(channels.map((c) => [c.channel_id, c])),
        statuses: Object.fromEntries(statuses.map((s) => [s.agent_id, s])),
      });
    } catch (error) {
      get().toast(error instanceof Error ? error.message : String(error));
    }
  },

  upsertAgent(agent) {
    set((state) => ({ agents: { ...state.agents, [agent.agent_id]: agent } }));
  },

  setConnection(connection) {
    set({ connection, ...(connection !== "open" ? { savedMessages: null } : {}) });
    if (connection !== "open") return;
    // A reconnect replays only new events, so a history that failed to load would stay missing.
    const view = useUi.getState().view;
    for (const [channelId, timeline] of Object.entries(get().timelines)) {
      if (!timeline.failed) continue;
      if (view.kind === "channel" && view.channelId === channelId && view.anchorSeq !== undefined)
        void get().loadAround(channelId, view.anchorSeq);
      else void get().loadTimeline(channelId);
    }
  },

  toast(message, tone) {
    const id = ++toastId;
    set((state) => ({ toasts: [...state.toasts.slice(-3), tone ? { id, message, tone } : { id, message }] }));
    window.setTimeout(() => get().dismissToast(id), 6000);
  },

  dismissToast(id) {
    set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }));
  },
}));

/** Report a failed action as a toast and rethrow nothing. */
export function reportError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  useWorkspace.getState().toast(message);
}
