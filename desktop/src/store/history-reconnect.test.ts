import { afterEach, expect, it, vi } from "vitest";
import { resolveBackendUrl } from "../api/client";
import type { ServerFrame, WorkspaceEvent } from "../api/types";
import { buildTimeline, sortedEvents } from "../lib/timeline";
import { workspaceSocket } from "./socket";
import { useWorkspace } from "./workspace";

const base = useWorkspace.getState();
function event(seq: number, extra: Partial<WorkspaceEvent> = {}): WorkspaceEvent {
  return {
    id: seq, seq, channel_id: "c1", kind: "message", ts: "2026-12-14T10:00:00Z",
    author_kind: "human", author_id: "local", run_id: null, chain_id: 1, hop: 0,
    payload: { text: `Message ${seq}`, mentions: [] }, ...extra,
  };
}
const page = (start: number) => Array.from({ length: 100 }, (_, i) => event(start + i));

class FakeSocket {
  static sockets: FakeSocket[] = [];
  send = vi.fn();
  onopen: (() => void) | null = null;
  onmessage: ((message: { data: string }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  constructor() { FakeSocket.sockets.push(this); }
  close() { /* close events are delivered by the test */ }
  receive(frame: ServerFrame) { this.onmessage?.({ data: JSON.stringify(frame) }); }
}

afterEach(() => {
  workspaceSocket.stop();
  useWorkspace.setState(base, true);
  FakeSocket.sockets = [];
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("keeps live timeline events and the reconnect cursor when older history fails, then retries", async () => {
  vi.useFakeTimers();
  vi.stubEnv("VITE_LGT_BACKEND_URL", "http://lgt.test");
  vi.stubGlobal("WebSocket", FakeSocket);
  let finishOlder!: (response: Response) => void;
  const pendingOlder = new Promise<Response>((resolve) => { finishOlder = resolve; });
  const latest = page(101);
  latest[98] = event(199, {
    kind: "run_status", author_kind: "system", author_id: "system", run_id: "r1",
    payload: { agent_id: "a1", status: "running" },
  });
  const fetchMock = vi.fn(async (url: string) => {
    switch (new URL(url).pathname) {
      case "/channels/c1/events": return Response.json(page(1));
      case "/channels":
      case "/agents/status": return Response.json([]);
      default: throw new Error(`Unexpected request: ${url}`);
    }
  }).mockResolvedValueOnce(Response.json(latest)).mockReturnValueOnce(pendingOlder);
  vi.stubGlobal("fetch", fetchMock);

  await resolveBackendUrl();
  workspaceSocket.start();
  const first = FakeSocket.sockets[0];
  first.onopen?.();
  expect(JSON.parse(first.send.mock.calls[0][0])).toEqual({ last_id: null });
  first.receive({ type: "cursor", last_id: 200 });
  await useWorkspace.getState().loadTimeline("c1");
  expect(useWorkspace.getState().timelines.c1).toMatchObject({ oldestSeq: 101, hasOlder: true, loading: false });

  const loading = useWorkspace.getState().loadOlder("c1");
  const olderUrl = "http://lgt.test/channels/c1/events?before_seq=101&limit=100";
  expect(fetchMock).toHaveBeenLastCalledWith(olderUrl, expect.objectContaining({ method: "GET" }));
  expect(useWorkspace.getState().timelines.c1.loading).toBe(true);
  const reply = event(201, {
    author_kind: "agent", author_id: "a1", run_id: "r1", payload: { text: "Live reply", mentions: [] },
  });
  const edit = event(202, { kind: "message_edit", payload: { target_seq: 200, text: "Edited message" } });
  const terminal = event(203, {
    kind: "run_status", author_kind: "system", author_id: "system", run_id: "r1",
    payload: { agent_id: "a1", status: "completed", final_seq: 201 },
  });
  first.receive({ type: "event", event: reply });
  expect(useWorkspace.getState().lastEventId).toBe(201);
  first.receive({ type: "event", event: edit });
  first.receive({ type: "delta", run_id: "r1", channel_id: "c1", text: "Partial" });
  first.receive({ type: "event", event: terminal });
  finishOlder(Response.json({ error: { message: "History temporarily unavailable" } }, { status: 503 }));
  await loading;

  function expectTimeline(start: number) {
    const state = useWorkspace.getState();
    const timeline = state.timelines.c1;
    expect(timeline.loading).toBe(false);
    expect(timeline.oldestSeq).toBe(start);
    expect(sortedEvents(timeline.events).map((item) => item.seq))
      .toEqual(Array.from({ length: 204 - start }, (_, i) => start + i));
    expect(timeline.events[201]).toEqual(reply);
    expect(timeline.events[202]).toEqual(edit);
    expect(timeline.events[203]).toEqual(terminal);
    expect(state.lastEventId).toBe(203);
    expect(state.runs.r1.status).toBe("completed");
    expect(state.partials.r1).toBeUndefined();
    const blocks = buildTimeline(sortedEvents(timeline.events), state.runs);
    expect(blocks.find((block) => block.key === "msg:200")).toMatchObject({ text: "Edited message", edited: true });
    expect(blocks.filter((block) => block.type === "run" && block.messages.some((message) => message.seq === 201)))
      .toMatchObject([{ status: "completed", live: false, messages: [reply] }]);
  }
  expectTimeline(101);
  expect(useWorkspace.getState().timelines.c1.hasOlder).toBe(true);
  expect(useWorkspace.getState().toasts).toMatchObject([{ message: "History temporarily unavailable" }]);

  first.onclose?.({ code: 1006, reason: "" });
  await vi.advanceTimersByTimeAsync(1000);
  const second = FakeSocket.sockets[1];
  second.onopen?.();
  expect(JSON.parse(second.send.mock.calls[0][0])).toEqual({ last_id: 203 });

  await useWorkspace.getState().loadOlder("c1");
  expect(fetchMock.mock.calls.filter(([url]) => url === olderUrl)).toHaveLength(2);
  expectTimeline(1);
});
