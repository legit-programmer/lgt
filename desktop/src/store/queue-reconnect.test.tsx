import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { QueueItem, ServerFrame, WorkspaceEvent } from "../api/types";
import { Timeline } from "../features/channel/Timeline";
import type { BlockContext } from "../features/channel/blocks";
import { workspaceSocket } from "./socket";
import { useWorkspace } from "./workspace";

vi.mock("../api/client", async (original) => ({
  ...await original<typeof import("../api/client")>(),
  socketUrl: () => "ws://127.0.0.1/ws",
  api: {
    events: vi.fn(),
    channels: vi.fn().mockResolvedValue([]),
    agentStatuses: vi.fn().mockResolvedValue([]),
    markRead: vi.fn().mockResolvedValue(undefined),
  },
}));

// Only the wire and HTTP responses are synthetic: socket reconnect, frame
// reduction, timeline building and message controls use production code.
class FixtureSocket {
  static sockets: FixtureSocket[] = [];
  send = vi.fn();
  onopen: (() => void) | null = null;
  onmessage: ((message: { data: string }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  constructor() { FixtureSocket.sockets.push(this); }
  close() {}
  receive(frame: ServerFrame) { this.onmessage?.({ data: JSON.stringify(frame) }); }
}

const base = useWorkspace.getState();
const message: WorkspaceEvent = {
  id: 4, seq: 4, channel_id: "channel", kind: "message", ts: "2026-12-08T00:00:00Z",
  author_id: "local", author_kind: "human", run_id: null, chain_id: 1, hop: 0,
  payload: { text: "Later task", mentions: [] },
};
const otherMessage: WorkspaceEvent = {
  ...message, id: 5, seq: 1, channel_id: "other", payload: { text: "Still pending", mentions: [] },
};
const queued: QueueItem = {
  queue_id: 1, event_seq: 4, agent_id: "alpha", state: "awaiting_agent",
  created_at: message.ts, steerable: true,
};
const retained: QueueItem = { ...queued, queue_id: 2, event_seq: otherMessage.seq };
const context: BlockContext = {
  channelId: "channel", isDm: false, cwd: "", agents: {}, memberIds: new Set(),
  handles: new Set(), displayName: "You", runs: {}, onReply: vi.fn(),
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FixtureSocket);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  useWorkspace.setState(base, true);
});
afterEach(() => {
  workspaceSocket.stop();
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  FixtureSocket.sockets = [];
});

it.each([
  { outcome: "completed", overflow: false },
  { outcome: "cancelled", overflow: false },
  { outcome: "completed", overflow: true },
  { outcome: "cancelled", overflow: true },
])("replaces stale queue controls after $outcome offline (overflow=$overflow)", async ({ outcome, overflow }) => {
  const history: Record<string, WorkspaceEvent[]> = { channel: [message], other: [otherMessage] };
  vi.mocked(api.events).mockImplementation(async (channelId) => history[channelId]);
  await useWorkspace.getState().loadTimeline("channel");
  await useWorkspace.getState().loadTimeline("other");
  workspaceSocket.start();
  const first = FixtureSocket.sockets[0];
  first.onopen?.();
  expect(JSON.parse(first.send.mock.calls[0][0])).toEqual({ last_id: null });
  await act(async () => {
    first.receive({ type: "cursor", last_id: 5 });
    first.receive({ type: "queue", channel_id: "channel", items: [queued] });
    first.receive({ type: "queue", channel_id: "other", items: [retained] });
  });

  render(<>
    <div data-testid="channel"><Timeline channelId="channel" ctx={context} empty={null} /></div>
    <div data-testid="other"><Timeline channelId="other" ctx={{ ...context, channelId: "other" }} empty={null} /></div>
  </>);
  const channel = within(screen.getByTestId("channel"));
  const other = within(screen.getByTestId("other"));
  for (const view of [channel, other]) {
    expect(view.getByText("queued → agent")).toBeTruthy();
    expect(view.getByRole("button", { name: "Steer" })).toBeTruthy();
    expect(view.getByRole("button", { name: "Cancel" })).toBeTruthy();
  }

  act(() => first.onclose?.({ code: 1006, reason: "" }));
  // A cancelled delivery can leave its message in the transcript if another
  // recipient already received it. Neither durable event is a queue snapshot.
  const missed: WorkspaceEvent = {
    ...message, id: 6, seq: 5, author_id: "system", author_kind: "system",
    ...(outcome === "completed" ? {
      kind: "run_status", run_id: "r1", payload: { agent_id: "alpha", status: "completed" },
    } : {
      kind: "delivery_cancelled", payload: { target_seq: message.seq, agent_ids: ["alpha"], retracted: false },
    }),
  };
  history.channel = [message, missed];

  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  const second = FixtureSocket.sockets[1];
  act(() => second.onopen?.());
  expect(JSON.parse(second.send.mock.calls[0][0])).toEqual({ last_id: 5 });
  await act(async () => {
    second.receive(overflow
      ? { type: "resync", channels: ["channel", "other"], last_id: 6 }
      : { type: "event", event: missed });
  });
  expect(useWorkspace.getState().lastEventId).toBe(6);
  expect(channel.getByRole("button", { name: "Steer" })).toBeTruthy();

  act(() => {
    second.receive({ type: "queue", channel_id: "channel", items: [] });
    second.receive({ type: "queue", channel_id: "other", items: [retained] });
  });
  expect(useWorkspace.getState().queues).toEqual({ channel: [], other: [retained] });
  expect(channel.getByText("Later task")).toBeTruthy();
  expect(channel.queryByText("queued → agent")).toBeNull();
  expect(channel.queryByRole("button", { name: "Steer" })).toBeNull();
  expect(channel.queryByRole("button", { name: "Cancel" })).toBeNull();
  expect(other.getByText("queued → agent")).toBeTruthy();
  expect(other.getByRole("button", { name: "Steer" })).toBeTruthy();
  expect(other.getByRole("button", { name: "Cancel" })).toBeTruthy();
});
