import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { RunStatus, WorkspaceEvent } from "../api/types";
import { RunSegment } from "../features/channel/blocks";
import { buildTimeline, sortedEvents, type RunBlock } from "../lib/timeline";
import { useWorkspace } from "./workspace";

vi.mock("../api/client", async (original) => ({
  ...await original<typeof import("../api/client")>(),
  api: { events: vi.fn(), cancelRun: vi.fn() },
}));

const base = useWorkspace.getState();
const startedAt = "2026-12-14T10:00:00Z";
const endedAt = "2026-12-14T10:00:01Z";
const terminalStatuses = ["completed", "failed", "cancelled"] as const;
type TerminalStatus = typeof terminalStatuses[number];

function event(seq: number, extra: Partial<WorkspaceEvent> = {}): WorkspaceEvent {
  return {
    id: seq, seq, channel_id: "c1", ts: startedAt, kind: "message",
    author_kind: "human", author_id: "local", run_id: null, chain_id: 1, hop: 0,
    payload: { text: `Message ${seq}`, mentions: [] }, ...extra,
  };
}

function runStatus(seq: number, status: RunStatus): WorkspaceEvent {
  const terminal = status === "completed" || status === "failed" || status === "cancelled";
  return event(seq, {
    kind: "run_status", author_kind: "system", author_id: "system", run_id: "r1",
    payload: {
      run_id: "r1", agent_id: "a1", status,
      started_at: status === "queued" ? null : startedAt,
      ended_at: terminal ? endedAt : null, duration_ms: terminal ? 1000 : null,
      ...(terminal ? { final_seq: status === "completed" ? 5 : null } : {}),
      ...(status === "failed" ? { text: "Synthetic failure" } : {}),
    },
  });
}

// The run's statuses are in the nine older events, not in the latest 100.
function history(terminal?: TerminalStatus): WorkspaceEvent[] {
  const events = Array.from({ length: 109 }, (_, i) => event(i + 1));
  events[1] = runStatus(2, "queued");
  events[2] = runStatus(3, "starting");
  events[3] = runStatus(4, "running");
  events[4] = event(5, { author_kind: "agent", author_id: "a1", run_id: "r1", payload: { text: "Synthetic reply", mentions: [] } });
  if (terminal) events[5] = runStatus(6, terminal);
  return events;
}

async function loadLatest(events: WorkspaceEvent[]) {
  vi.mocked(api.events).mockResolvedValueOnce(events.slice(9));
  await useWorkspace.getState().loadTimeline("c1");
  expect(api.events).toHaveBeenLastCalledWith("c1", { limit: 100 });
  expect(useWorkspace.getState().timelines.c1).toMatchObject({ oldestSeq: 10, hasOlder: true, loading: false });
  expect(Object.keys(useWorkspace.getState().timelines.c1.events)).toHaveLength(100);
}

function expectHistory(status: RunStatus, live: boolean, count = 109) {
  const state = useWorkspace.getState();
  const timeline = state.timelines.c1;
  expect(api.events).toHaveBeenLastCalledWith("c1", { before_seq: 10, limit: 100 });
  expect(timeline).toMatchObject({ oldestSeq: 1, hasOlder: false, loading: false });
  const events = sortedEvents(timeline.events);
  expect(events.map((event) => event.seq)).toEqual(Array.from({ length: count }, (_, i) => i + 1));

  // Use the real timeline model and run segment, including the actual Stop button.
  const blocks = buildTimeline(events, state.runs);
  const block = blocks.find((block): block is RunBlock => block.type === "run" && block.runId === "r1");
  if (!block) throw new Error("Expected the loaded run in the timeline");
  render(<RunSegment block={block} ctx={{
    channelId: "c1", isDm: false, cwd: "", agents: {}, memberIds: new Set(), handles: new Set(),
    displayName: "You", runs: state.runs, onReply: vi.fn(),
  }} />);
  expect(screen.queryByRole("button", { name: "Stop" }) !== null).toBe(live);
  expect(block).toMatchObject({ status, live });
  expect(state.runs.r1).toEqual({
    run_id: "r1", channel_id: "c1", agent_id: "a1", status,
    started_at: startedAt, ended_at: live ? null : endedAt, duration_ms: live ? null : 1000,
  });
  if (status === "failed" || status === "cancelled") {
    expect(blocks).toContainEqual(expect.objectContaining({ type: "run_end", event: expect.objectContaining({ payload: expect.objectContaining({ status }) }) }));
  }
  expect(api.cancelRun).not.toHaveBeenCalled();
}

beforeEach(() => { vi.clearAllMocks(); useWorkspace.setState(base, true); });
afterEach(cleanup);

it.each(terminalStatuses)("keeps a %s run finished when its entire lifecycle is loaded from older history", async (status) => {
  const events = history(status);
  useWorkspace.getState().applyFrame({ type: "agent_status", agent_id: "a1", state: "idle", active_runs: [], activity: null, last_failure: null });
  await loadLatest(events);
  expect(useWorkspace.getState().runs.r1).toBeUndefined();

  vi.mocked(api.events).mockResolvedValueOnce(events.slice(0, 9));
  await useWorkspace.getState().loadOlder("c1");
  expectHistory(status, false);
});

it("keeps a genuinely running run active and uses its latest status in the older page", async () => {
  const events = history();
  await loadLatest(events);
  expect(useWorkspace.getState().runs.r1).toBeUndefined();

  vi.mocked(api.events).mockResolvedValueOnce(events.slice(0, 9));
  await useWorkspace.getState().loadOlder("c1");
  expectHistory("running", true);
});

it("preserves the newer status already loaded in the latest page", async () => {
  const events = history();
  events[107] = runStatus(108, "completed");
  await loadLatest(events);
  expect(useWorkspace.getState().runs.r1.status).toBe("completed");

  vi.mocked(api.events).mockResolvedValueOnce(events.slice(0, 9));
  await useWorkspace.getState().loadOlder("c1");
  expectHistory("completed", false);
});

it("preserves a terminal frame received while the older page is in flight", async () => {
  const events = history();
  await loadLatest(events);
  let resolve!: (events: WorkspaceEvent[]) => void;
  vi.mocked(api.events).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  const loading = useWorkspace.getState().loadOlder("c1");
  expect(useWorkspace.getState().timelines.c1.loading).toBe(true);
  const newer = runStatus(110, "completed");
  useWorkspace.getState().applyFrame({ type: "event", event: newer });
  expect(useWorkspace.getState().runs.r1.status).toBe("completed");
  resolve(events.slice(0, 9));
  await loading;

  expectHistory("completed", false, 110);
  expect(useWorkspace.getState().timelines.c1.events[110]).toEqual(newer);
  expect(useWorkspace.getState().lastEventId).toBe(110);
});
