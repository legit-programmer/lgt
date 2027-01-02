---
id: 20261008-live-state
title: Live state frames
tags: [backend, api]
created: 2026-10-08
updated: 2026-12-25
related: [20261008-websocket-protocol, 20261008-event-store, 20261008-screens, 20261008-context-and-sessions, 20261224-everything, 20261225-tray-and-notifications]
summary: The server-computed state behind the sidebar, status dots, activity lines, context header and usage — channel summaries, agent statuses, context stats, usage totals, plan limits, profile — and when each is published.
---

# Live state frames

> Summary: The server-computed state behind the sidebar, status dots, activity lines, context header and usage — channel summaries, agent statuses, context stats, usage totals, plan limits, profile — and when each is published.

The UI shows these objects as they are. Each one has an HTTP route for the first load and a WebSocket frame for changes. `Orchestrator.snapshot_frames` builds the initial set.

Context frames go through `_context_frames`, which skips (and logs) an agent whose `context_stats` raises `WorkspaceError`, such as a custom agent whose command no longer probes. One such agent used to abort the WebSocket handshake, so the client reconnected in a loop and never received any state frames.

| Object | HTTP | Built by | Published when |
| --- | --- | --- | --- |
| Channel summary: `members`, `last_activity_at`, `preview {seq, kind, author_id, text_excerpt}`, `unread_count`, `active_runs`, `primary_agent_id`, `ownership_version`, `allow_handoff`, `routing_mode`, `active_task_agent_ids` | `GET /channels` | `Store.channel_summary` and `routing_state` | Any event in the channel (`_publish_summary`), or a read-cursor change |
| Agent status: `state` (`idle`, `working`, `queued`, `failed`, `done` or `needs_you`), `active_runs`, `activity {kind, summary, since}`, `question {run_id, channel_id, seq, text}`, `last_failure` | `GET /agents/status` | `Orchestrator.agent_statuses` | After every publish or read-cursor change, when changed (`_publish_agent_statuses`) |
| Context: `mode`, `start_seq`, `messages_in_context`, `context_tokens`, `model_context_window`, `checkpoint_seq` | `GET /channels/{id}/context?agent_id=` | `Orchestrator.context_stats` | Usage updates, resets, checkpoints, cwd changes, edits |
| Usage totals by agent | `GET /usage` | `Store.usage` | Every usage update |
| Plan limits | `GET /harnesses/{h}/limits` | `Store.get_harness_limits` | Backend startup (`Orchestrator.refresh_limits`), or a harness `limits` event: Codex `account/rateLimits/updated`, or Claude's per-turn `rate_limit_event` (see [harness adapters](harness-adapters.md#claude-plan-limits)) |
| Profile | `GET /me` | `Store.get_human_profile` | `PATCH /me` |
| Finished work: `enabled`, unreviewed terminal runs with conversation, agent and anchor | `GET /finished-work` | `Orchestrator.finished_work` and `Store.finished_work` | Terminal events, preference/review actions, conversation changes and agent edits; replacement snapshot on reconnect |
| Workspace settings: `checkpoint_summarizer {harness, model, default_models}`, read-only `checkpoints` limits | `GET /workspace/settings` | `Orchestrator.workspace_settings` | `PATCH /workspace/settings` (`workspace_settings` frame) |
| Saved messages: current excerpts with channel, author and original seq | `GET /saved-messages` | `Store.saved_messages` | Save/unsave, edit/deletion and metadata changes; gateway resolves each `saved_messages` frame at send time |

## Rules

- **`done` and `needs_you` mean an unread reply** (`Orchestrator._unread_reply`). They follow the agent's latest completed run: `needs_you` when its final reply ends with a question for the person (`transfers.closing_question`), `done` otherwise. Reading the reply returns the agent to `idle`, so neither one nags. The question test reads the text only; it can take a closing courtesy such as "Anything else?" for a question.
- **`question` is what a `needs_you` agent asks**: the line its reply closes with, or the text of Everything's question card or proposals. It stays while the agent is busy with other work, which `state` then shows instead, until the reply is read or a later run ends. The [tray and notifications](../desktop/tray-and-notifications.md) go by it.
- **A question on a task Everything handed out is `done`, not `needs_you`.** Everything hears the result and asks the person itself if it has to.
- **Read cursors are server state** (`POST /channels/{id}/read {seq}`). They advance monotonically and survive restarts. Unread counts include agent messages after the cursor.
- **Review is distinct from reading:** `POST /finished-work/{run_id}/review` persists a review and republishes the inbox, not an unread count. The workspace opts in via `PATCH /finished-work`; disabled is the default.
- **Previews follow edits.** Deleted messages stay out of the sidebar preview until an explicit restore, which uses the latest text.
- **No currency:** `cost_usd` is never returned. Usage means token counters and the harness's own plan-limit windows.
- **Ownership is channel-wide:** the desktop uses the server's `routing_mode` and stored primary. It never guesses the next recipient from completion order or the last speaker. Delegated task activity is attributed to its parent; independent overlap keeps the selected primary. An unavailable primary reports `routing_mode: unassigned` until the user selects a member.

## Everything

The `everything` frame holds the alias, agent, chosen CLI and model, check-ups, connected channels with summary state, repeating work, and open tasks with the agents busy on each. `Everything.publish` sends it only when it changed.

## Related

- [WebSocket protocol](websocket-protocol.md) — frame delivery and order.
- [Event store](event-store.md) — the queries behind summaries and usage.
- [Screens](../desktop/screens.md) — where each object is displayed.
- [Context and sessions](context-and-sessions.md) — how context stats are derived.
- [Everything](everything.md) — the cross-channel conversation.
- [Tray icon and notifications](../desktop/tray-and-notifications.md) — how a question reaches the person outside the window.
