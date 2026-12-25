---
id: 20261224-everything
title: Everything
tags: [backend, desktop, routing, runs, context, ui]
created: 2026-12-24
updated: 2026-12-25
related: [20261008-routing, 20261008-dispatch-and-queue, 20261008-context-and-sessions, 20261008-live-state, 20261008-event-store, 20261008-harness-adapters, 20261008-screens, 20261008-timeline-model, 20261008-run-lifecycle, 20261012-mobile-client, 20261008-full-permission-agents, 20261208-message-steering]
summary: The one conversation that works across channels - setup, connected channels and summaries, the action block, delegated tasks, the @chief alias, proposals and questions, loop limits, and the messaging-style UI.
---

# Everything

> Summary: The one conversation that works across channels - setup, connected channels and summaries, the action block, delegated tasks, the @chief alias, proposals and questions, loop limits, and the messaging-style UI.

## What it is

One special channel, at most one per workspace, where the person texts an agent that knows the connected channels and hands work to them. It only chats and delegates. The person picks the agent at setup and can change it later. It answers to an alias, `chief` by default, which no agent may use as a handle.

The backend rules live in `lgt/everything.py` (`Everything`, owned by `Orchestrator.everything`). Routes and payloads: `docs/backend-reference.md#everything`.

## The conversation

A `kind="channel"` row with `everything=1` (a partial unique index allows one). It has quiet replies, automatic checkpoints and no handoff. Ordinary routes can't rename, archive, move or change its members (`Orchestrator._assert_ordinary`), and only `/new` works as a command.

Its turns set `Turn.chat_only`, so the CLI gets no tools ([full permissions](../decisions/full-permission-agents.md)). They bypass the `concurrent_runs` semaphore, so a workspace full of running tasks never stops it from replying.

## Channels and summaries

The person connects channels; none are connected at first. Channels it creates with approval are connected automatically. Connecting requests a summary from the workspace checkpoint summarizer, never from the channel's agents. Summaries run two at a time, start from the previous one, and call no model when nothing is new. The agent asks for a fresh one with `summarize`. The prompt (`_summary_input`) asks for skimmable Markdown: one sentence on what the channel is for, then short headings with bullets.

## Actions

A reply can end with one fenced `lgt-everything` JSON block. `split_actions` removes it, and `_prepare` validates each action: `delegate`, `follow_up`, `summarize`, `ask`, `propose_channel`, `propose_agent`. What it started goes in the message's `payload.everything`.

A rejected action wakes the agent once to correct itself. If the retry is also rejected, the message carries `everything.failed` and the UI says nothing was started, so "On it" never stands over work nobody received.

## Delegated tasks

Each task posts its briefing in the target channel as an `everything`-authored message with its own event chain. The chain's active runs and pending deliveries are the task's status (`settle`), which also covers work the agent delegates further. Deliveries from different chains don't share a run (`isolate`), except that a briefing may join what waits before it. Every status change logs an `everything_task` event. A task the person cancels doesn't wake the agent.

### A busy agent

A briefing never waits behind other work in its channel (`_expedite`). Only Everything's messages do this; the person's and the agents' own messages queue as before.

1. If the agent has a run there, the briefing is [steered](message-steering.md) into it.
2. If the harness can't take messages during a run, that run is stopped (`_replace`) and a new one starts. It doesn't matter who started the run. A `system` event (`run_replaced`) says so in the channel, the new prompt warns about half-done changes, and a task that was stopped ends as `cancelled` with the reason, without waking Everything.
3. A run that is still starting gets 30 seconds, and a steerable run that refuses gets 5, because it is usually about to end with its answer. A run waiting for a free slot is left alone until it starts.

Tasks for one agent in one message share a turn, so they don't stop each other. Messages the person had queued for that agent join the new run.

A steered or joined briefing runs in another chain. `carry` stores that chain in `carrier_chain_id`, and the task's runs, reports and end are then read from both chains.

## Hearing back

What the agent needs to know arrives as `everything_inbox` events, which queue a delivery but aren't conversation: `report`, `mention`, `task_finished`, `task_failed`, `summary`, `action_error`.

- **Agents** write the alias in their reply. That works only in connected channels or on a task Everything gave them; otherwise a `system` event says it wasn't notified.
- **The person** can use the alias in any channel or DM. Only that message is shared. The channel's primary isn't dispatched unless another agent is mentioned too.
- Everything always replies in its own conversation.

`everything_max_rounds` (default 8) limits how many automatic rounds can follow one message from the person.

## Questions and proposals

`ask` shows a card; the answer is an ordinary message with `answers_seq`. A proposal creates nothing until the person approves it, with their edits. Approval checks everything before creating anything, connects the new channel and starts its optional first task. Decisions are `everything_response` events.

## UI (`desktop/src/features/everything/`)

- `EverythingSetup.tsx` (`#/everything`): agent, channels, alias.
- `EverythingScreen.tsx`: the conversation. `lib/everything.ts` (`buildChat`, `taskView`) turns the log into bubbles and hides inbox, task and run events. `Timeline` still owns scrolling, paging and read state, through its `render` prop.
- Receipts: the person's latest message shows **Delivered**, then **Seen** with the time once the run that picked it up is running. The typing bubble starts then too. Its text comes from `activity.phase` in the `everything` frame (`Everything._activity` follows the trigger and the streamed reply), worded by `activityLines`; a long step moves on to a second line, such as "Looking through your channels". A message waiting behind another reply keeps **Delivered** and a Cancel button.
- `TaskChip.tsx`: one capsule per task, under each message that started or continued it, in the bubble's colour, with the channel and status. Hover or keyboard focus grows it into a small card with the title, agent and activity or error; it covers what follows, so the chat never moves. Live activity comes from the `everything` frame, the final status from the log.
- `ChannelPanel.tsx`: a chip opens its channel beside the chat, with a live timeline, threads and composer (`useConversation`).
- `EverythingPanel.tsx`: connected channels, agent and alias. A channel row shows two lines on what the channel is for (its purpose, or the summary's first paragraph) and when the summary was updated. **Show summary** opens the rest as Markdown; summaries written before 2026-12-25 are plain paragraphs. The ⋯ menu holds **Open channel**, **Update summary** and **Disconnect**, and a failed summary shows its error with **Try again**.
- `QuestionCard.tsx`, `ProposalCard.tsx`: the cards.

The sidebar pins it above the other rows and leaves it out of Channels. Composers elsewhere suggest the alias, in DMs too.

**On phones** the side channel and the settings panel are full-screen sheets that close with ×, a right swipe or Android Back. The header stays on one row, cards stack their fields, controls are at least 44px, and tapping a bubble shows its Reply and Save actions, which appear on hover elsewhere. A first tap on a task's capsule grows it and a second opens the channel.

## Related

- [Routing](routing.md) — how ordinary channels pick recipients.
- [Dispatch and queue](dispatch-and-queue.md) — the queue its deliveries use.
- [Context and sessions](context-and-sessions.md) — its prompt is always rebuilt cold.
- [Live state frames](live-state.md) — the `everything` frame.
- [Event store](event-store.md) — its event kinds and tables.
- [Harness adapters](harness-adapters.md) — what `chat_only` passes to each CLI.
- [Decision: agents run with full permissions](../decisions/full-permission-agents.md) — the one exception.
- [Screens and features](../desktop/screens.md) — where the UI sits in the app.
- [Timeline model](../desktop/timeline-model.md) — delegated messages in ordinary channels.
- [Mobile client](../desktop/mobile-client.md) — phone layout rules.
- [Run lifecycle](run-lifecycle.md) — the run events behind Seen.
- [Message steering](message-steering.md) — how briefings reach a busy agent.
