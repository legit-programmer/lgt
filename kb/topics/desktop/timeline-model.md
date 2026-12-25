---
id: 20261008-timeline-model
title: Timeline model
tags: [desktop, ui]
created: 2026-10-08
updated: 2026-12-25
related: [20261008-client-state, 20261008-screens, 20261008-event-store, 20261008-run-lifecycle, 20261012-message-replies, 20261025-focus-mode, 20261208-message-steering, 20261224-everything]
summary: The rules buildTimeline uses to turn a channel's events into blocks — human messages, run segments with tool groups, routing notices, run failures, dividers, notices — and how the Timeline component scrolls and marks read.
---

# Timeline model

> Summary: The rules buildTimeline uses to turn a channel's events into blocks — human messages, run segments with tool groups, routing notices, run failures, dividers, notices — and how the Timeline component scrolls and marks read.

## Files

- `desktop/src/lib/timeline.ts`: `buildTimeline(events, runs, queue)`, `toolGroupSummary` and `toolName`. It is pure and tested in `timeline.test.ts`.
- `desktop/src/features/channel/blocks.tsx`: one component per block type.
- `desktop/src/features/channel/Timeline.tsx`: scrolling, paging, anchors, read cursor and Jump to latest.
- `desktop/src/features/channel/ThreadPanel.tsx`: one run's thread in the right column, built by `buildThread(events, runId)`.

## Block rules

| Block | From | Notes |
| --- | --- | --- |
| `human` | Human `message` | `message_edit` events are applied (edited text, `deleted`). A `queue` item marks it `queuedFor` (`awaiting_agent`) or `awaitingRoute`, which renders the dashed queued style with Cancel. Items the server reports `steerable` also fill `steerableFor`, which adds a Steer button per recipient ([steering](../backend/message-steering.md)). Deleted messages are hidden. |
| `run` | Agent `message`, `tool_call`, `tool_result` and `tool_summary` events with the same `run_id` | One block per **segment** of a run. A segment ends at a human message or a context reset, so later output appears after the interruption. A run with no output yet still gets a block at its `queued`/`running` status event. |
| `routing` | `routing_decision` | Recipient chips and reason. Historical router decisions remain readable; historical suggestions are text only. |
| `run_end` | Terminal `run_status` that is `failed` or `cancelled` | Failure uses the server's `text`. Cancellation shows the duration. |
| `divider` | `context_reset`, `context_checkpoint` | |
| `notice` | `member_added`, `member_removed`, `cwd_changed`, `channel_changed`, `delivery_cancelled`, `delivery_steered`, `ownership_changed`, `agent_transfer`, `system` | Ownership selections and transfer outcomes stay visible in history. |

- **Live segment:** the last segment of a run whose status is `queued`, `starting` or `running` is live. It shows the working badge with an elapsed clock, the partial text with a caret, the last three tool rows, and Stop.
- **Tool groups:** finished segments with two or more tools collapse into "ran N tools · read · bash ×2 · pass/err · duration". Each child row expands to its output.
- **Tool images:** when a `tool_result` carries `images`, `ToolImages.tsx` shows their thumbnails under the tool row (`/attachments/{id}/thumbnail`). Clicking one opens the full image in a dialog with Save. `images_omitted` shows as a short note. In a threaded run, they appear in the thread.
- **Quiet summaries:** `tool_summary` supplies `RunBlock.toolSummary` and renders names/counts without expandable raw tools. A summary-only finished run remains visible. The backend owns suppression; see [Focus mode](../backend/focus-mode.md).
- **Run threads:** like Slack, a run's progress lives in a thread and the channel keeps only its final reply. `buildTimeline` threads a run when it is live, or when its terminal `run_status` carries `final_seq` (implemented contract D7 in `design/backend-gaps.md`). All of the run's segments fold into one block: the segment that holds the final reply, or the last one. That block keeps the final reply and any `tool_summary`, and gets `RunBlock.thread` with counts of updates, tools and tool errors, plus a one-line preview of the latest step. The channel shows a thread link under the block. While the run is live, the link previews the latest streamed line, so the channel no longer grows during a run. Clicking it opens `ThreadPanel` in the detail column (`useUi.openThread`, `detailTab: "thread"`, also in DMs). The panel lists progress messages and every tool row in log order, then the live partial text. The final reply is left out: it lives in the channel only. It follows the stream while you're at its bottom. Runs logged before `final_seq` existed have no field and stay inline. A thread only covers the pages the timeline has loaded. The review prototype looks up the run with `GET /runs/{run_id}`. When its `trigger_seq` points to a loaded message, `threadPrompt` displays that message with edits applied and hides deleted messages.
- **Long messages:** the person's own messages taller than about 400px collapse to 300px (`components/Collapsible.tsx`), with the text fading out at the bottom of the bubble and a Show more / Show less toggle. Expanding animates `max-height` to the measured height once, so nothing repaints continuously. Agent messages are not collapsed.
- **Continuations:** consecutive blocks from the same speaker drop the header (`cont`).
- **Hidden blocks:** empty, finished segments are dropped.
- **Replies:** committed human/agent messages offer whole-message replies and text-selection replies. Each source is a message event, rather than an entire run/tool group. Sent quotes render above the new message; nested quotes and tools are outside the selectable source body.
- **Transfer mentions:** `Markdown` renders `<@agent_id:handoff>` and `<@agent_id:delegation>` as `@handle` using the backend's agent roster. Code examples stay literal. Rendering never dispatches work; the backend processes completed agent messages.

## Timeline component behavior

- **Pinned to the bottom:** a `ResizeObserver` keeps the view at the bottom while streaming, unless the user has scrolled up.
- **Jump to latest:** once you scroll away from the bottom, a floating button appears above the composer. A separate "New activity" label appears inside it when events arrive while you are away. Activation scrolls smoothly back and re-pins. Focus returns to the timeline when the button had focus. Switching channels re-pins too.
- **Latest reply:** a subdued label marks the most recent agent reply visible in the conversation. Live progress remains in its run thread.
- **Composer overlap:** the composer floats over the bottom of the timeline. `ChannelScreen` publishes its height as `--composer-h`, and `.timeline-inner` pads by that amount, so the newest message rests just above it.
- **Paging:** scrolling near the top loads older pages, and CSS `overflow-anchor` keeps the position steady. While a page loads, `TimelineSkeleton` shows message-shaped placeholders: four rows for the first page, two above loaded messages for an older page. Agent rows sit on the left and the person's on the right. Their pulse is stepped, not eased, so it doesn't repaint every frame over the window glass.
- **Anchors:** palette search results open the channel with `anchorSeq`. After history paging loads the event, `Timeline` prefers the exact message or tool-call row rather than its run header. If the event is folded out of the channel into a run thread, it opens that thread and `ThreadPanel` scrolls to and highlights the matching row. Human messages and final replies stay in the channel. Selecting the same hit again is a new navigation request; ordinary live updates do not reopen a closed thread.
- **Read cursor:** `POST /channels/{id}/read` is sent after 400ms near the bottom of the visible timeline. Scroll and document visibility changes recheck the latest seq without waiting for another event. Leaving the bottom or hiding the window cancels the pending acknowledgment; a smooth jump must actually reach the bottom threshold, and switching channels cancels the old timer.
- **Performance:** blocks use `content-visibility: auto` rather than a virtual list.

## Delegated work

A message with `author_kind: "everything"` becomes a `delegated` block under Everything's mark, with the task title, and **focus on** or **focus off** when Everything chose that for the thread. Its routing decision has no notice. A decision with `method: "everything"` and no agents shows "Sent to @chief". Everything's own log uses `lib/everything.ts` instead of `buildTimeline`.

## Related

- [Message replies](../backend/message-replies.md) — author targeting, backend previews and composer drafts.

- [Client state](client-state.md) — where events, runs and queues come from.
- [Screens](screens.md) — the views that host the timeline.
- [Event store](../backend/event-store.md) — event kinds.
- [Run lifecycle](../backend/run-lifecycle.md) — run statuses that drive live segments.
- [Everything](../backend/everything.md) — the cross-channel conversation.
