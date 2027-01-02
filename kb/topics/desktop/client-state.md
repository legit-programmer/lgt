---
id: 20261008-client-state
title: Client state and socket
tags: [desktop, api]
created: 2026-10-08
updated: 2027-01-02
related: [20261008-websocket-protocol, 20261008-timeline-model, 20261008-http-actions-ws-state, 20261008-desktop-architecture, 20261224-everything]
summary: The Zustand workspace store (what it holds, how frames are applied, timeline paging), the socket's reconnect and resync logic, and the UI store with hash routing.
---

# Client state and socket

> Summary: The Zustand workspace store (what it holds, how frames are applied, timeline paging), the socket's reconnect and resync logic, and the UI store with hash routing.

## Workspace store (`desktop/src/store/workspace.ts`)

| Field | Source |
| --- | --- |
| `agents`, `channels`, `statuses`, `me` | `boot()` over HTTP, then the `agent`, `channel_summary`, `agent_status` and `me` frames |
| `finishedWork` | Complete authoritative `finished_work` snapshot replaces preference and items on each frame, including reconnect and review. No optimistic removal or unread-derived state. |
| `savedMessages` | Complete `saved_messages` snapshot/updates; clear on disconnect or resync, never mutate optimistically |
| `workspaceSettings` | The `workspace_settings` snapshot frame; the Settings screen fetches `GET /workspace/settings` only if it hasn't arrived (a 404 means the backend predates it and needs a restart) |
| `timelines[channelId]` | `{events by seq, oldestSeq, hasOlder, loading, failed}`. Filled by `loadTimeline` (latest 100), `loadOlder` (`before_seq`) and `loadAround(seq)`, then by `event` frames for loaded channels only. |
| `partials[runId]` | `delta` and `partial_snapshot` frames. Cleared by the run's `message` event or its terminal `run_status`. |
| `runs[runId]` | `run_status` events plus the `active_runs` of `agent_status`. Gives each run its agent, status and `started_at`. A successful older-page load keeps the last status per run in that ascending page, with already loaded or live run state taking precedence. |
| `queues[channelId]`, `contexts["channel:agent"]`, `usage`, `limits` | The `queue`, `context`, `usage` and `harness_limits` frames |
| `lastEventId` | Null until the server acknowledges the initial head; then the latest durable cursor used on reconnect (including zero) |
| `toasts` | Action failures and socket `error` frames |

Result anchors from Finished work use the existing `loadAround` path, paging to the anchor without a fixed page-count limit and stopping if a page makes no progress.

If an older-page request fails, `loadOlder` clears loading on the current timeline, preserving live events received in flight and allowing a retry from the same oldest sequence. The failure is reported as a toast.

If the latest page fails, `loadTimeline` marks the timeline `failed`, so it doesn't count as loaded. Opening the conversation again retries it, and so does `setConnection("open")`, because a reconnect replays only new events. With a search hit open, the retry pages back to it. Desktop and phone behave the same.

A `cursor` frame acknowledges the initial head and refreshes any timeline loaded before subscription, closing the startup gap. Replay-overflow `resync` frames also advance the cursor.

Each `queue` frame replaces that channel’s pending list, including an empty list. Reconnect snapshots cover every subscribed channel, so stale queued badges and Steer/Cancel actions clear even if the live queue update was missed.

The channel composer's **Send once to** picker uses the current member roster and keeps the choice in the per-channel draft. HTTP success consumes the submitted choice, even if the user has already started typing another message. A failed send keeps the choice and contents for retry. If the selected member disappears from the roster, the composer asks for another member or a return to channel routing. Busy members can be selected and use the normal queue.

`applyFrame` is the single reducer for socket frames, and `store/workspace.test.ts` tests it. A `resync` frame reloads summaries and force-reloads every open timeline.

## Socket (`desktop/src/store/socket.ts`)

- It sends `{last_id: lastEventId, token}` on open when connected to a daemon; manual mode omits the token. `api/client.ts` holds launch tokens only in memory; paired-device payloads persist in local storage under `lgt.pairedConnection`.
- It reconnects with exponential backoff, capped at 15 s, and refreshes summaries before each reconnect.
- A 1008 policy close stops automatic retries and shows the server reason, including credential revocation.
- The connection state moves through `connecting`, `open`, `reconnecting` and `unreachable`.
- `send()` exists, but every action goes over HTTP; see [the decision](../decisions/http-actions-ws-state.md).

## UI store (`desktop/src/store/ui.ts`)

- `view`: `home`, `channel` (with an optional `anchorSeq`), `agent-new`, `agent-edit`, `onboarding`, `finished-work`, `saved`, or `settings` (with an optional `section`). It is synced to the URL hash: `#/c/<id>`, `#/agents/new`, `#/agents/<id>`, `#/onboarding`, `#/finished-work`, `#/saved`, `#/settings[/<section>]`.
- The prototype remembers the tab that opened a thread and whether to restore navigation after an artefact preview.
- The detail panel tab, the run filter and the selected run; the palette and new-channel dialog flags.
- The theme (`lgt.theme`) and sidebar visibility (`lgt.sidebar`), both stored in `localStorage`. They are per-window display preferences, not workspace state.
- View history (`history`, `historyIndex`, `back()`, `forward()`) for the top bar's arrows and Alt+←/→. Automatic redirects pass `{ replace: true }`, so Back never lands on an empty view.

## Composer drafts (`desktop/src/features/channel/Composer.tsx`)

Ordinary uploads and their previews live with the in-memory draft for each channel or DM. Uploads can finish while another conversation is open. Returning restores the file chips and any upload error. A successful send clears the submitted files and releases their previews. A failed send keeps the draft for retry. Removing a pending file discards the server attachment if the upload finishes afterward.

On phones, switching through the conversation drawer restores the same draft and file controls in the existing composer layout.

## Everything

The workspace store keeps the latest `everything` frame. The UI store keeps `sideChannel`, the conversation open beside Everything (detail tab `channel`); opening another view clears it.

## Related

- [WebSocket protocol](../backend/websocket-protocol.md) — the frames being applied.
- [Timeline model](timeline-model.md) — how timelines become blocks.
- [HTTP for actions, WebSocket for state](../decisions/http-actions-ws-state.md) — why actions don't use the socket.
- [Desktop architecture](desktop-architecture.md) — boot sequence.
- [Everything](../backend/everything.md) — the cross-channel conversation.
