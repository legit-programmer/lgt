---
id: 20261208-message-steering
title: Message steering
tags: [backend, runs, harness]
created: 2026-12-08
updated: 2026-12-24
related: [20261008-dispatch-and-queue, 20261008-harness-adapters, 20261008-context-and-sessions, 20261025-focus-mode, 20261008-cancel-retracts-message, 20261224-everything]
summary: How a queued message is steered into its busy recipient's running turn — eligibility, the reserve/steer/commit handshake, Codex turn/steer and Claude open stdin, follow-up answers, and how resumed sessions avoid seeing it twice.
---

# Message steering

> Summary: How a queued message is steered into its busy recipient's running turn — eligibility, the reserve/steer/commit handshake, Codex turn/steer and Claude open stdin, follow-up answers, and how resumed sessions avoid seeing it twice.

A message to a busy agent waits in the [queue](dispatch-and-queue.md) as `awaiting_agent`. **Steer** delivers it into the agent's running turn instead of waiting for the next one. The user chooses it per message. Only [Everything](everything.md)'s briefings steer automatically.

## Eligibility (`Orchestrator._steer_target`)

A queue item is steerable when all of these hold. `queue_items` reports the result as `steerable`, and `_status` republishes the queue when a run starts running.

- the message is the local human's own, or a briefing from Everything (delegated agent messages keep their own turns);
- it is not a skill invocation;
- the recipient has an active run in the channel whose status is `running`, not being cancelled;
- the run's runner defines `steer` (`CodexAppServerRunner`, `ClaudeRunner`). Gemini and custom runners don't. The `/harnesses` catalog mirrors this as `capabilities.steer`.

## Handshake (`Orchestrator.steer_delivery`)

`POST /channels/{id}/messages/{seq}/steer` runs three steps, so the harness round trip never blocks the channel mailbox:

1. **Reserve** (mailbox). Validate, pick the item (`agent_id` is required when several are queued), and record it in `_steering`. Capture the channel sequence and render the input with `context.render_steer` using edits through that sequence. The prompt includes a `<steering>` note, the message line, its reply quote and attachment lines. The pump skips reserved items and `cancel_delivery` refuses them.
2. **Steer**: `await runner.steer(prompt, attachments)`. Exceptions count as refusal.
3. **Commit** (mailbox). Release the reservation. If accepted, mark the item `dispatched` and append `delivery_steered` with `target_seq`, `agent_id`, `run_id`, and the captured `edits_through_seq`. If refused, pump and raise `WorkspaceError`. The item stays queued for the next turn in the same context, or is visibly cancelled if Fresh context intervened.

## Adapters

- **Codex** (`CodexAppServerRunner.steer`): `AsyncTurnHandle.steer` sends app-server `turn/steer` with the active turn as `expectedTurnId`, so app-server refuses input for a turn that has ended. Review and compaction turns are not steerable (`activeTurnNotSteerable`). Images go in as `LocalImageInput`.
- **Claude** (`ClaudeRunner.steer`): `StreamingRunner` keeps stdin open when `keeps_stdin_open` is set, and closes it at the first `result`. Steering writes another stream-json `user` line. The CLI adds it at the next tool boundary of the turn; if the turn is already answering, it runs as a follow-up turn of the same process with its own `result`. Verified on Claude Code 2.1.339: input still buffered when stdin closes is processed too, so any write that lands before the close is handled.

## Answers before the steering input

A steered run may answer and then continue. `turn_completed` marks that boundary:

- Claude: emitted before the first output that follows a `result`, carrying that result's text as `final_message`. A second `result` cannot clear an earlier failure.
- Codex: emitted before the next item when a steered turn continues past an `agentMessage` with phase `final_answer`.

With Focus off, the orchestrator commits the pending or carried answer as a reply of its own; the run's final reply is still committed at finish. With Focus on, every message is already committed, so the event changes nothing. See [Focus mode](focus-mode.md).

## Context accounting

The session that received the message has seen it, but its `last_seen_seq` is still the run's `delta_end_seq`. So:

- `render_delta` in `resume` mode skips messages listed in this agent's `delivery_steered` events (`context.steered_seqs`). Cold rebuilds render them in log order.
- `resolve_session` rebuilds cold when an edit falls after the captured cutoff, including an edit submitted while acknowledgement is pending. Receipts without `edits_through_seq` use their event sequence as the cutoff.

## Desktop

`HumanMessage` (`features/channel/blocks.tsx`) shows **Steer** beside Cancel for each recipient in `steerableFor` (from `steerable` queue items), naming the agent when the message is queued for several. A failure is reported. `delivery_steered` and a cancellation due to Fresh context render as notices.

## Related

- [Dispatch and queue](dispatch-and-queue.md) — queue states and the pump that skips reserved items.
- [Harness adapters](harness-adapters.md) — the runners that implement `steer`.
- [Context and sessions](context-and-sessions.md) — resume deltas and session invalidation.
- [Focus mode](focus-mode.md) — which answers are committed with Focus off.
- [Cancel retracts message](../decisions/cancel-retracts-message.md) — the other action on a queued message.
- [Everything](everything.md) — steers its briefings, or stops the run when it can't.
