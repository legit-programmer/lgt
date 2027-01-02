---
id: 20261008-event-store
title: Event store
tags: [backend, storage]
created: 2026-10-08
updated: 2026-12-25
related: [20261008-glossary, 20261008-dispatch-and-queue, 20261008-live-state, 20261008-attachments, 20261008-mutable-channel-cwd, 20261025-focus-mode, 20261208-message-steering, 20261224-everything]
summary: The SQLite schema, the append-only event log and its event kinds, triggers that enforce invariants, migrations, FTS search, and the summary and usage queries.
---

# Event store

> Summary: The SQLite schema, the append-only event log and its event kinds, triggers that enforce invariants, migrations, FTS search, and the summary and usage queries.

## Files

- `lgt/schema.sql`: tables, indexes and triggers. It is applied on every open, so every statement is idempotent (`IF NOT EXISTS`, `DROP ... IF EXISTS`).
- `lgt/store.py`: the `Store` class, a synchronous SQLite wrapper with WAL, `busy_timeout`, foreign keys, and `transaction()`, which nests through savepoints.

## Tables

| Table | Purpose |
| --- | --- |
| `agents` | Agent config. Later columns are `avatar`, `hue`, `extra_args`, `command`, `retired_at` and `dm_channel_id`. |
| `channels` | Name, kind, cwd, `cwd_managed`, `next_seq`, checkpoint counter, `archived_at`, shared `primary_agent_id`, `ownership_version`, `allow_handoff`, and `focus_mode` (default false). |
| `channel_members` | Human and agent memberships. A trigger requires agents to exist. |
| `events` | The immutable log, unique on `(channel_id, seq)`. `id` is the global cursor. |
| `runs` | Run rows, token counters, `duration_ms`, structured `error`, context usage, `task_owner_id`, and the turn's ownership version. |
| `agent_sessions` | Resumable session state per agent and channel. |
| `dispatch_queue` | Durable deliveries with a `state` and parent `task_owner_id` for delegation. |
| `attachments` | Upload metadata and `message_seq` once sent. |
| `finished_work_reviews` | Durable reviewed run IDs per human, independent of unread counts; added idempotently without changing historical events. |
| `read_cursors` | The last read seq per channel and human. |
| `harness_limits` | The latest plan-limit snapshot per harness. |
| `human_profiles` | Display names. |
| `saved_messages` | Owner-scoped references to original channel/message sequences, keyed by human, channel and sequence. Text is resolved from the log at read time, with membership and deletion checks. |
| `workspace_settings` | JSON workspace preferences by key; including `checkpoint_summarizer` and `finished_work_enabled`. A missing key means the configured default applies. |
| `search_fts` | An FTS5 virtual table over message and tool text, created by `_migrate`. |

## Invariants enforced in SQL

- **`events_no_update` / `events_no_delete`:** the log is append-only.
- **`events_one_run_status_idx`:** a run has at most one terminal `run_status` event.
- **`attachments_bind_once` / `attachments_keep_sent`:** a sent attachment can't be rebound or deleted.
- **`channel_members_agent_exists`:** memberships must reference existing agents.

The original `channels_cwd_immutable` trigger is dropped; see [mutable channel cwd](../decisions/mutable-channel-cwd.md).

## Appending

`Store.append_event` runs under `BEGIN IMMEDIATE`. It allocates `seq` from `channels.next_seq` and predicts the `AUTOINCREMENT` id, so a human root event can carry its own `chain_id`. Events not authored by the human must pass the `chain_id` of the event that caused them. The orchestrator wraps every append in `_append`, which also maintains the checkpoint size counter. A `ContextMeter` (`lgt/context.py`) per channel adds each event to that counter instead of reading the log back; only an edit, checkpoint, reset or rolled back transaction makes it count again. The store maintains the search index.

## Event kinds

| Kind | Author | Purpose |
| --- | --- | --- |
| `message` | Human or agent | Text, mentions and attachments |
| `message_edit` | Human | Edits or deletes an earlier message. The original is never changed. |
| `tool_call`, `tool_result` | Agent | Normalized tool activity |
| `tool_summary` | Agent | Names/counts retained when a Focus-off run terminates |
| `run_status` | System | Run lifecycle |
| `routing_decision` | System | Who receives a message, and why |
| `ownership_changed` | System | User selection or accepted handoff, with the new channel ownership version |
| `agent_transfer` | System | Requested, accepted, or rejected handoff/delegation |
| `context_reset`, `context_checkpoint` | Human, summarizer | Context boundaries |
| `cwd_changed`, `member_added`, `member_removed`, `channel_changed` | Human | Channel changes |
| `delivery_cancelled` | Human | Cancelled pending deliveries |
| `delivery_steered` | Human | A queued message steered into a running turn: `target_seq`, `agent_id`, `run_id` ([steering](message-steering.md)) |
| `system` | System | For example `max_hops` and `/cancel` notices |

## Migrations

`Store._migrate` adds missing columns with `ALTER TABLE`, normalizes old run errors and durations, assigns hues and avatars to agents that lack them, and builds `search_fts` when needed. Database version 2 rebuilds existing search indexes once from the immutable log. Version 3 turns stored `critters` avatars into Embers with distinct shapes. Version 4 rebuilds the search index once more, so that each row's `rowid` is its event's `id`.

Search indexes the latest text of each visible message. The latest edit that explicitly sets `deleted` controls visibility, and `deleted: false` restores the message with its latest text. Sidebar previews and unread counts use the same index and look rows up by `rowid`; never filter `search_fts` by `channel_id` or `seq`, which FTS5 can only do by reading every row.

Ownership columns migrate additively. Existing channels start without an assigned primary and allow handoffs; their first eligible selection/assignment establishes ownership without editing old events. Legacy runs and deliveries with null task attribution fall back to their recipient as owner. New writes update the projection and append the ownership event in the same mailbox transaction.

The additive `focus_mode` migration preserves the append-only log and defaults existing channels/DMs to off. Quiet runs store `tool_summary` events (`author_handle`, `tools`, `total`) instead of raw calls/results. See [Focus mode](focus-mode.md).

## Query helpers

- `scrollback`: pages of events with exclusive `before_seq` / `after_seq` cursors.
- `replay`: events after a global id, for the WebSocket.
- `channel_summary`: a channel's members, preview, unread count and active runs.
- `finished_work`: terminal ordinary human-started runs in open member conversations, excluding reviewed IDs.
- `usage`: token totals by agent, channel or day.
- `search`: matches across channels, agents and messages. Every word must start a word of the message, in any order; words in double quotes stay together. Messages with the words exactly as typed come first, then the newest.
- `latest_ended_runs`: an agent's last completed, failed and cancelled run, for its status.

## Everything

`channels.everything` marks the one Everything channel (partial unique index). `everything_channels` holds connections and summaries, and `everything_tasks` holds delegated tasks with their focus choice and latest look, and `everything_checks` holds scheduled check-ups; all are mutable state, and `everything_schedules` holds repeating work. Its alias, CLI and model, and check-up interval are the `everything` workspace setting. The log records `everything_task`, `everything_response` and `everything_inbox`. A message with `author_kind="everything"` starts a new chain in its channel.

## Related

- [Glossary](../overview/glossary.md) — seq, id, chain, hop.
- [Dispatch and queue](dispatch-and-queue.md) — how `dispatch_queue` rows move between states.
- [Live state](live-state.md) — the summaries built from these tables.
- [Attachments](attachments.md) — the attachments table in context.
- [Everything](everything.md) — the cross-channel conversation.
