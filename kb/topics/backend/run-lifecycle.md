---
id: 20261008-run-lifecycle
title: Run lifecycle
tags: [backend, runs]
created: 2026-10-08
updated: 2026-12-25
related: [20261008-dispatch-and-queue, 20261008-harness-adapters, 20261008-context-and-sessions, 20261008-live-state, 20261025-focus-mode, 20261208-message-steering, 20261224-everything]
summary: Run statuses and the events they emit, how runner output becomes log events, cancellation, failure normalization, and orphan recovery after a crash.
---

# Run lifecycle

> Summary: Run statuses and the events they emit, how runner output becomes log events, cancellation, failure normalization, and orphan recovery after a crash.

## Statuses

`queued` → `starting` → `running` → one of `completed`, `failed` or `cancelled`. Each transition appends a `run_status` event whose payload comes from `_run_payload`: `run_id`, `agent_id`, `status`, `started_at`, `ended_at` and `duration_ms`. Failures add a structured `error` and a human-readable `text`.

## Execution (`Orchestrator._execute`)

1. It waits on the global run semaphore. If the run is cancelled while waiting, it finishes as `cancelled`.
2. It marks the run `starting` and creates the managed cwd if needed.
3. It gets a runner from `runner_factory(harness)`, which is `HarnessRegistry.runner`, and iterates `runner.start(turn)`.
4. Each `NormalizedEvent` passes through `_output` inside the channel mailbox. The table below describes Focus-on behavior. [Focus mode](focus-mode.md) defaults off: intermediate text and raw tools are discarded, tool counts are retained, and `_finish` commits only a successful final reply. Each turn captures its channel mode at dispatch.

| Runner event | Effect |
| --- | --- |
| `process_started` | Stores the pgid or pid. |
| `run_started` | Stores `harness_session_id`; the status becomes `running`, and the queue is republished because its items may now be steerable. |
| `text_delta` | Appended to the in-memory partial and published as a `delta` frame. **Not stored.** |
| `message` | Parses inline handoff/delegation mentions and legacy transfer controls, then appends an agent `message` with `author_handle`, mentions and transfer metadata. Clears the partial. Eligible recipients are enqueued, up to `max_hops`. Streaming deltas never dispatch transfers. |
| `tool_call`, `tool_result` | Appended. They also update the agent's live activity. |
| `usage` | Accumulates the token counters and context usage on the run, then publishes `usage` and `context` frames. |
| `turn_completed` | With Focus off, commits the answer given before steering input as its own reply (the carried `final_message`, else the pending candidate). With Focus on, nothing: it is already committed. See [Message steering](message-steering.md). |
| `limits` / `rate_limits` | Stores a `harness_limits` snapshot and publishes `harness_limits`. |
| `run_finished` | Finishes the run: `completed` if `ok` is true, otherwise `failed`, or `cancelled` when the run was cancelled. |

5. If the stream ends without `run_finished`, the run finishes `failed` with "harness ended without a terminal event".

## Finishing (`_finish`)

- `completed`: writes a `Session` with `last_seen_seq = delta_end_seq`, clean for Focus-on turns and dirty for quiet turns. It never uses the channel's current max seq, which would silently drop messages queued during the run.
- `failed` or `cancelled` after reaching `running`, or while `starting` a resumed session: marks the session `dirty`, so the next turn rebuilds cold. A resume failure before `run_started` cannot leave a clean session in a retry loop. Queued cancellations do not invalidate a session.
- In all cases it clears the partial, publishes the event, pumps the queue, and on completion considers a checkpoint.

Terminal `run_status` events written by `Orchestrator._finish` always include `final_seq: int | null`. For completed Focus-on runs, it identifies the last committed agent message unless its phase is `commentary`. Unlabelled messages qualify. For completed Focus-off runs, it identifies the final message committed at completion. Runs with no final reply, failed runs, and cancelled runs use `null`. Non-terminal statuses omit the field. Older events without the field retain inline rendering.

`_append_output` tracks the last committed message seq and phase per run. `_finish` clears that tracking after selecting the final reply.

The queued status event also records `inbox_trigger_seq`, the latest ordinary human delivery in the dispatch batch (null for agent-only or skill work). This supports the opt-in Finished work inbox without treating agent-generated follow-ups as human-started merely because they share the original chain. Steering does not reclassify a running turn. `delivery_seqs` lists every event the run picked up; [Everything](everything.md) derives its Seen receipts from it.

## Errors (`lgt/run_errors.py`)

- `normalize_error` maps a raw error to `{code, message, exit_code, signal}`. Codes are `oom`, `auth`, `timeout`, `permission`, `signal`, `cancelled` and `harness`. Two more say that Lgt itself ended: `interrupted` when it was quit and `orphaned` when it crashed (`CUT_OFF_CODES`). An exit code of 137 alone is never treated as out of memory.
- `failure_text` builds a line such as "codex exited 137 (out of memory) after 2m 31s".
- `gateway._event_payload` also enriches older or terminal `run_status` events served over HTTP from the run row.

## Cancellation (`cancel_run`)

1. Records why in `_cancelled`: the person's stop, or `INTERRUPTED` while the orchestrator is closing.
2. Calls `runner.cancel()`: Codex interrupts the turn, and streaming runners terminate the process tree after `cancel_grace_seconds`.
3. Cancels the task and finishes the run as `cancelled` if it isn't terminal yet.

Removing a member, archiving a channel, retiring an agent and shutdown all go through `cancel_run`. Quitting leaves the run `cancelled` with error code `interrupted`, so [Everything](everything.md) can offer to pick the work up. The terminal payload doesn't tell the other causes apart; see gap D5 in `design/backend-gaps.md`.

## Orphan recovery

`Orchestrator.start` handles runs that were still active when the previous backend stopped:
- On POSIX, it kills the run's surviving process group.
- On Windows, the Job Object has already ended the process tree; the backend never kills a stored pid, because the pid may have been reused.
- It then marks the run `failed` with error `orphaned`, dirties the session, and replays the durable queue.

## Related

- [Dispatch and queue](dispatch-and-queue.md) — how runs are created.
- [Harness adapters](harness-adapters.md) — the producers of `NormalizedEvent`.
- [Context and sessions](context-and-sessions.md) — what clean or dirty sessions mean.
- [Live state](live-state.md) — the `agent_status` and `usage` frames runs drive.
- [Everything](everything.md) — reads `delivery_seqs` for Seen receipts.
