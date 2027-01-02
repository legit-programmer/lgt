import { describe, expect, it } from "vitest";
import type { EverythingLiveTask, EverythingTaskPayload, WorkspaceEvent } from "../api/types";
import { activityLines, buildChat, comingTime, fieldLabel, fieldText, repeats, responseKey, taskView, type BubbleItem } from "./everything";
import { buildTimeline } from "./timeline";

function ev(seq: number, kind: string, payload: object, extra: Partial<WorkspaceEvent> = {}, minute = seq): WorkspaceEvent {
  return {
    id: seq, channel_id: "home", seq, ts: new Date(Date.UTC(2026, 11, 24, 10, minute)).toISOString(), kind,
    author_kind: "system", author_id: "system", run_id: null, chain_id: 1, hop: 0, payload: payload as Record<string, unknown>, ...extra,
  };
}
const human = { author_kind: "human", author_id: "local" } as const;
const agent = { author_kind: "agent", author_id: "a1" } as const;
const task = (extra: Partial<EverythingTaskPayload> = {}): EverythingTaskPayload => ({
  task_id: "t1", source_seq: 2, channel_id: "c1", channel_name: "backend", agent_id: "a2", title: "Fix login",
  status: "running", error: null, message_seq: 7, ...extra,
});
const live = (extra: Partial<EverythingLiveTask> = {}): EverythingLiveTask => ({
  task_id: "t1", channel_id: "c1", status: "running", agents: [], ...extra,
});
const bubbles = (events: WorkspaceEvent[]) => buildChat(events).items.filter((item): item is BubbleItem => item.type === "bubble");

it("says what Everything is doing, and only mentions channels it has", () => {
  expect(activityLines({ phase: "thinking", channel_name: null }, true)).toEqual(["Working on it", "Looking through your channels", "Still on it"]);
  expect(activityLines({ phase: "thinking", channel_name: null }, false)).toEqual(["Working on it", "Still on it"]);
  expect(activityLines({ phase: "reading", channel_name: "#backend" }, true)[0]).toBe("Reading #backend");
  expect(activityLines({ phase: "looking", channel_name: "Gmail" }, true)[0]).toBe("Looking in Gmail");
  expect(activityLines({ phase: "looking", channel_name: null }, true)[0]).toBe("Looking in your apps");
});

describe("buildChat", () => {
  it("keeps working notes out of the conversation and attaches the latest task state to its message", () => {
    const chat = buildChat([
      ev(1, "message", { text: "fix login" }, human),
      ev(2, "message", { text: "On it", everything: { tasks: [] } }, agent),
      ev(3, "everything_task", task({ status: "pending" })),
      ev(4, "everything_task", task({ status: "finished" })),
      ev(5, "everything_inbox", { type: "report", text: "done" }, { author_kind: "everything", author_id: "everything" }),
      ev(6, "run_status", { status: "completed" }),
    ]);
    expect(chat.items.map((item) => item.type)).toEqual(["time", "bubble", "bubble"]);
    expect(chat.tasks.get(2)).toEqual([task({ status: "finished" })]);
  });

  it("shows a task under the message that started it and under each follow-up", () => {
    const named = { everything: { tasks: [{ task_id: "t1", channel_id: "c1", channel_name: "backend", title: "Fix login" }] } };
    const chat = buildChat([
      ev(2, "message", { text: "On it", ...named }, agent), ev(3, "everything_task", task()),
      ev(4, "message", { text: "Asked again", ...named }, agent), ev(5, "everything_task", task({ status: "finished" })),
    ]);
    expect([...chat.tasks]).toEqual([[2, [task({ status: "finished" })]], [4, [task({ status: "finished" })]]]);
  });

  it("shows Delivered until the agent starts on a message, then Seen", () => {
    const run = (seq: number, status: string, extra = {}) => ev(seq, "run_status", { run_id: "r1", status, ...extra });
    const wait = [{ queue_id: 1, event_seq: 5, agent_id: "a1", state: "awaiting_agent" as const, created_at: "", steerable: false }];
    const receipts = (events: WorkspaceEvent[], queue: typeof wait = []) => buildChat(events, queue).items
      .flatMap((item) => (item.type === "bubble" && item.side === "me" ? [item.receipt?.state ?? null] : []));
    const log = [ev(1, "message", { text: "a" }, human), ev(2, "message", { text: "b" }, human), run(3, "queued", { delivery_seqs: [1, 2] })];
    expect(receipts(log)).toEqual([null, "delivered"]);
    log.push(run(4, "running"), ev(5, "message", { text: "c" }, human));
    expect(receipts(log, wait)).toEqual([null, "seen", "delivered"]);
    const [, b] = bubbles([...log, run(6, "completed")]);
    expect(b.receipt).toEqual({ state: "seen", ts: log[3].ts });
    // Never claimed for a message whose run failed before it started, or without a record.
    expect(receipts([log[0], log[1], log[2], run(4, "failed")])).toEqual([null, "delivered"]);
    expect(receipts([log[0]])).toEqual([null]);
  });

  it("keeps a check-up out of the conversation unless it failed", () => {
    const inbox = { author_kind: "everything", author_id: "everything" } as const;
    const log = (status: string) => [
      ev(1, "message", { text: "On it" }, agent),
      ev(2, "everything_inbox", { type: "check_up", text: "new messages" }, inbox),
      ev(3, "run_status", { run_id: "r1", status: "queued", delivery_seqs: [2] }),
      ev(4, "run_status", { run_id: "r1", status, error: { message: "No plan left" } }),
      ev(5, "everything_inbox", { type: "note", text: "You told the user nothing." }, inbox),
    ];
    for (const status of ["completed", "cancelled"]) {
      expect(buildChat(log(status)).items.map((item) => item.type)).toEqual(["time", "bubble"]);
    }
    expect(buildChat(log("failed")).items.at(-1)).toMatchObject({ type: "failed", during: "check-up", text: "No plan left" });
  });

  it("says when it was repeating work that failed or was stopped", () => {
    const log = (status: string, delivered = [2]) => [
      ev(1, "message", { text: "Every morning, then" }, human),
      ev(2, "everything_inbox", { type: "scheduled", text: "due", title: "Morning check" }, { author_kind: "everything", author_id: "everything" }),
      ev(3, "run_status", { run_id: "r1", status: "queued", delivery_seqs: delivered }),
      ev(4, "run_status", { run_id: "r1", status, error: { message: "No plan left" } }),
    ];
    expect(buildChat(log("failed")).items.at(-1)).toMatchObject({ type: "failed", during: "repeating work" });
    // With a message of the person's in the same turn, it is their answer that failed.
    expect(buildChat(log("failed", [1, 2])).items.at(-1)).toMatchObject({ type: "failed", during: null });
    expect(buildChat(log("cancelled")).items.at(-1)).toMatchObject({ type: "stopped" });
  });

  it("joins bubbles from one side until a pause, a card or the other side", () => {
    const [a, b, c, d] = bubbles([
      ev(1, "message", { text: "a" }, agent, 0), ev(2, "message", { text: "b" }, agent, 1),
      ev(3, "message", { text: "c" }, agent, 30), ev(4, "message", { text: "d" }, human, 30),
    ]);
    expect([a, b, c, d].map((item) => [item.first, item.last])).toEqual([[true, false], [false, true], [true, true], [true, true]]);
  });

  it("starts a new time label after an hour of silence", () => {
    const items = buildChat([ev(1, "message", { text: "a" }, human, 0), ev(2, "message", { text: "b" }, human, 61)]).items;
    expect(items.map((item) => item.type)).toEqual(["time", "bubble", "time", "bubble"]);
  });

  it("shows the person's own mention from another channel, but no agent's", () => {
    const [mention, ...rest] = bubbles([
      ev(1, "everything_inbox", { type: "mention", text: "@chief look", channel_id: "c1", channel_name: "#backend", seq: 9 }, human),
      ev(2, "everything_inbox", { type: "report", text: "@chief done", channel_id: "c1", channel_name: "#backend", seq: 10 }),
    ]);
    expect(mention).toMatchObject({ side: "me", via: { channelId: "c1", name: "#backend", seq: 9 } });
    expect(rest).toEqual([]);
  });

  it("records answers, decisions, edits and failures", () => {
    const chat = buildChat([
      ev(1, "message", { text: "Who for?", everything: { question: { question: "Who for?", options: ["A"] } } }, agent),
      ev(2, "message", { text: "A", answers_seq: 1 }, human),
      ev(3, "everything_response", { target_seq: 1, proposal_id: "p1", decision: "declined", text: "" }, human),
      ev(4, "message_edit", { target_seq: 2, deleted: true }, human),
      ev(5, "run_status", { status: "failed", error: { message: "signed out" } }),
    ]);
    expect(chat.answers.get(1)).toBe("A");
    expect(chat.responses.get(responseKey(1, "p1"))?.decision).toBe("declined");
    expect(chat.items.map((item) => item.type)).toEqual(["time", "bubble", "failed"]);
    expect(chat.items.at(-1)).toMatchObject({ text: "signed out" });
  });
});

describe("taskView", () => {
  const run = { agent_id: "a3", run_id: "r1", activity: "Reading login.ts" };
  it.each([
    [task(), live({ agents: [{ ...run, status: "running" }] }), { state: "working", detail: "Reading login.ts", agentIds: ["a3"] }],
    [task(), live({ agents: [{ ...run, status: "queued", activity: null }] }), { state: "queued", agentIds: ["a3"] }],
    [task(), live(), { state: "queued", agentIds: ["a2"] }],
    [task({ status: "pending" }), undefined, { state: "queued" }],
    [task({ status: "finished" }), undefined, { state: "success", label: "Done" }],
    [task({ status: "failed", error: "No such agent" }), undefined, { state: "failed", detail: "No such agent" }],
    [task({ status: "cancelled" }), undefined, { state: "stopped", label: "Stopped" }],
  ])("describes %o", (logged, open, expected) => {
    expect(taskView(logged, open)).toMatchObject(expected);
  });
});

it("shows delegated work in its channel as one block without a routing notice", () => {
  const blocks = buildTimeline([
    ev(1, "message", { text: "Fix it", author_handle: "chief", everything_task: { task_id: "t1", title: "Fix login" } },
      { author_kind: "everything", author_id: "everything" }),
    ev(2, "routing_decision", { for_seqs: [1], agents: ["a2"], method: "everything", reason_code: "everything", reason: "" }),
  ], {}, []);
  expect(blocks.map((block) => block.type)).toEqual(["delegated"]);
});

it("spells out what a tool is given, leaving nothing out", () => {
  expect([fieldLabel("recipient_email"), fieldLabel("isHtml")]).toEqual(["Recipient email", "Is html"]);
  expect([fieldText(["a", "b"]), fieldText(false), fieldText(""), fieldText(null), fieldText(0)]).toEqual(["a, b", "No", "(empty)", "(empty)", "0"]);
  expect(fieldText({ start: { day: 1 } })).toContain('"day": 1');
});

it("words when work repeats and when it comes next", () => {
  expect(repeats({ days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], time: "09:00" })).toBe("Every day at 09:00");
  expect(repeats({ days: ["mon", "tue", "wed", "thu", "fri"], time: "09:00" })).toBe("Weekdays at 09:00");
  expect(repeats({ days: ["sat", "sun"], time: "10:15" })).toBe("Weekends at 10:15");
  expect(repeats({ days: ["mon", "fri"], time: "18:30" })).toBe("Mon, Fri at 18:30");
  const at = (day: number, hour: number) => new Date(2027, 0, day, hour);
  const coming = (day: number, hour: number) => comingTime(at(day, hour).toISOString(), at(4, 20).getTime());
  expect(coming(4, 21)).toBe("today 21:00");
  expect(coming(5, 9)).toBe("tomorrow 09:00");
  expect(coming(8, 9)).toBe(`${at(8, 9).toLocaleDateString(undefined, { weekday: "short" })} 09:00`);
  // A week ahead, the weekday's name would read as today.
  expect(coming(11, 9)).toBe(`${at(11, 9).toLocaleDateString(undefined, { day: "numeric", month: "short" })} 09:00`);
});
