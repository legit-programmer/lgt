import { describe, expect, it } from "vitest";
import type { WorkspaceEvent } from "../api/types";
import { buildTimeline, threadPrompt, toolGroupSummary, type RunBlock } from "./timeline";

let id = 0;
function ev(seq: number, kind: string, payload: Record<string, unknown>, extra: Partial<WorkspaceEvent> = {}): WorkspaceEvent {
  return {
    id: ++id, channel_id: "c1", seq, ts: `2026-10-08T10:00:${String(seq).padStart(2, "0")}Z`, kind,
    author_kind: "system", author_id: "system", run_id: null, chain_id: 1, hop: 0, payload, ...extra,
  };
}
const human = (seq: number, text: string) => ev(seq, "message", { text, mentions: [] }, { author_kind: "human", author_id: "local" });
const agentMsg = (seq: number, run: string, text: string) =>
  ev(seq, "message", { text, mentions: [] }, { author_kind: "agent", author_id: "a1", run_id: run });
const call = (seq: number, run: string, callId: string, tool: string) =>
  ev(seq, "tool_call", { tool_call_id: callId, tool, label: tool, summary: `${tool} thing` }, { author_kind: "agent", author_id: "a1", run_id: run });
const result = (seq: number, run: string, callId: string, isError = false) =>
  ev(seq, "tool_result", { tool_call_id: callId, is_error: isError, duration_ms: 100 }, { author_kind: "agent", author_id: "a1", run_id: run });
const status = (seq: number, run: string, value: string) =>
  ev(seq, "run_status", { run_id: run, agent_id: "a1", status: value }, { run_id: run });

describe("buildTimeline", () => {
  it("groups a run's messages and tools into one block", () => {
    const blocks = buildTimeline([
      human(1, "do it"),
      status(2, "r1", "queued"),
      call(3, "r1", "t1", "read"),
      result(4, "r1", "t1"),
      call(5, "r1", "t2", "bash"),
      result(6, "r1", "t2", true),
      agentMsg(7, "r1", "done"),
      status(8, "r1", "completed"),
    ], { r1: { status: "completed", agent_id: "a1" } });
    expect(blocks.map((b) => b.type)).toEqual(["human", "run"]);
    const run = blocks[1] as RunBlock;
    expect(run.messages.map((m) => m.payload.text)).toEqual(["done"]);
    expect(run.tools).toHaveLength(2);
    expect(run.tools[1].result?.payload.is_error).toBe(true);
    expect(run.live).toBe(false);
    const summary = toolGroupSummary(run.tools);
    expect(summary).toMatchObject({ count: 2, parts: ["read", "bash"], errors: 1, durationMs: 200 });
  });

  it("shows an active run without output as a live block", () => {
    const blocks = buildTimeline([human(1, "go"), status(2, "r1", "queued")], { r1: { status: "running", agent_id: "a1" } });
    expect(blocks[1]).toMatchObject({ type: "run", live: true, agentId: "a1" });
  });

  it("folds a live run interrupted by a human message into one threaded block after it", () => {
    const blocks = buildTimeline([
      status(1, "r1", "running"),
      agentMsg(2, "r1", "first"),
      human(3, "interrupt"),
      agentMsg(4, "r1", "second"),
    ], { r1: { status: "running", agent_id: "a1" } });
    expect(blocks.map((b) => b.type)).toEqual(["human", "run"]);
    const run = blocks[1] as RunBlock;
    expect(run.live).toBe(true);
    expect(run.messages).toEqual([]);
    expect(run.thread).toMatchObject({ runId: "r1", updates: 2, tools: 0 });
  });

  it("keeps a finished run without final_seq split around the interruption, inline", () => {
    const blocks = buildTimeline([
      status(1, "r1", "running"),
      agentMsg(2, "r1", "first"),
      human(3, "interrupt"),
      agentMsg(4, "r1", "second"),
      status(5, "r1", "completed"),
    ], { r1: { status: "completed", agent_id: "a1" } });
    expect(blocks.map((b) => b.type)).toEqual(["run", "human", "run"]);
    expect((blocks[0] as RunBlock).thread).toBeNull();
    expect((blocks[2] as RunBlock).messages.map((m) => m.payload.text)).toEqual(["second"]);
  });

  it("applies edits and marks queued and routing deliveries", () => {
    const blocks = buildTimeline(
      [human(1, "draft"), ev(2, "message_edit", { target_seq: 1, text: "final" }, { author_kind: "human" }), human(3, "later")],
      {},
      [{ queue_id: 1, event_seq: 3, agent_id: "a2", state: "awaiting_agent", created_at: "", steerable: true },
       { queue_id: 3, event_seq: 3, agent_id: "a3", state: "awaiting_agent", created_at: "", steerable: false },
       { queue_id: 2, event_seq: 1, agent_id: null, state: "awaiting_route", created_at: "", steerable: false }],
    );
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ type: "human", text: "final", edited: true, awaitingRoute: true, steerableFor: [] });
    expect(blocks[1]).toMatchObject({ type: "human", queuedFor: ["a2", "a3"], steerableFor: ["a2"], cont: true });
  });

  it("renders failures, dividers and notices, and hides finished empty runs", () => {
    const blocks = buildTimeline([
      status(1, "r1", "queued"),
      status(2, "r1", "failed"),
      ev(3, "context_reset", {}, { author_kind: "human" }),
      ev(4, "member_added", { agent_id: "a1", handle: "coder" }, { author_kind: "human" }),
      ev(5, "routing_decision", { agents: [], reason_code: "none", reason: "nobody" }),
    ], { r1: { status: "failed", agent_id: "a1" } });
    expect(blocks.map((b) => b.type)).toEqual(["run_end", "divider", "notice", "routing"]);
  });

  it("hides routine delivery to the primary and keeps mention routing", () => {
    const route = (seq: number, code: string, agents: string[]) =>
      ev(seq, "routing_decision", { for_seqs: [seq - 1], agents, method: code, reason_code: code, reason: code });
    const blocks = buildTimeline([
      human(1, "hi"), route(2, "primary", ["a1"]),
      human(3, "@a2 ping"), route(4, "mention", ["a2"]),
      human(5, "anyone?"), route(6, "primary", []),
    ], {});
    expect(blocks.map((b) => b.type)).toEqual(["human", "human", "routing", "human", "routing"]);
  });

  it("collapses back-to-back handoff toggles into the last one", () => {
    const blocks = buildTimeline([
      ev(1, "channel_changed", { allow_handoff: false }),
      ev(2, "channel_changed", { allow_handoff: true }),
      ev(3, "channel_changed", { name: "renamed" }),
    ], {});
    expect(blocks.map((b) => (b.type === "notice" ? b.event.seq : null))).toEqual([2, 3]);
  });

  it("keeps quiet tool summaries with the final reply without inventing expandable tools", () => {
    const blocks = buildTimeline([
      status(1, "r1", "running"),
      ev(2, "tool_summary", { tools: { read: 2, bash: 1 }, total: 3 }, { run_id: "r1", author_id: "a1" }),
      agentMsg(3, "r1", "Done"),
      status(4, "r1", "completed"),
    ], { r1: { status: "completed", agent_id: "a1" } });
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ type: "run", live: false, tools: [],
      toolSummary: { tools: { read: 2, bash: 1 }, total: 3 }, messages: [{ payload: { text: "Done" } }] });
  });

  it("drops an agent message that only repeats its run's failure", () => {
    const blocks = buildTimeline([
      human(1, "ping"),
      agentMsg(2, "r1", "Failed to authenticate"),
      ev(3, "run_status", { run_id: "r1", agent_id: "a1", status: "failed",
        text: "claude exited 1 (Failed to authenticate) after 4s" }, { run_id: "r1" }),
    ], { r1: { status: "failed", agent_id: "a1" } });
    expect(blocks.map((b) => b.type)).toEqual(["human", "run_end"]);
  });

  it("keeps ownership and transfer notices in the conversation", () => {
    const blocks = buildTimeline([
      human(1, "Schedule a meeting"),
      ev(2, "ownership_changed", { primary_agent_id: "a1", reason: "user_selection" }),
      ev(3, "agent_transfer", { mode: "handoff", status: "accepted", source: "a1", targets: ["a2"] }),
      ev(4, "ownership_changed", { primary_agent_id: "a2", reason: "accepted_handoff" }),
    ], {});
    expect(blocks.map((b) => b.type)).toEqual(["human", "notice", "notice", "notice"]);
  });
});

it("uses only the recorded thread trigger and respects edits, deletion and missing history", () => {
  const events = [human(1, "first"), human(2, "another request"), ev(3, "message_edit", { target_seq: 1, text: "edited" })];
  expect(threadPrompt(events, 1)).toBe("edited");
  expect(threadPrompt(events, undefined)).toBeNull();
  expect(threadPrompt(events, 5)).toBeNull();
  events.push(ev(4, "message_edit", { target_seq: 1, deleted: true }));
  expect(threadPrompt(events, 1)).toBeNull();
});
