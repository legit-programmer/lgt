---
id: 20261224-everything
title: Everything
tags: [backend, desktop, routing, runs, context, ui]
created: 2026-12-24
updated: 2027-01-02
related: [20261025-focus-mode, 20261008-routing, 20261008-dispatch-and-queue, 20261008-context-and-sessions, 20261008-live-state, 20261008-event-store, 20261008-harness-adapters, 20261008-screens, 20261008-timeline-model, 20261008-run-lifecycle, 20261012-mobile-client, 20261008-full-permission-agents, 20261208-message-steering, 20261225-connections]
summary: The one conversation that works across channels - setup, connected channels and summaries, the action block, reading threads, check-ups, repeating work, delegated tasks, the @chief alias, proposals and questions, loop limits, and the messaging-style UI.
---

# Everything

> Summary: The one conversation that works across channels - setup, connected channels and summaries, the action block, reading threads, check-ups, repeating work, delegated tasks, the @chief alias, proposals and questions, loop limits, and the messaging-style UI.

## What it is

One special channel, at most one per workspace, where the person texts an agent that knows the connected channels and hands work to them. It chats, delegates and looks things up in the person's [connected apps](connections.md#everything-in-the-apps). The person picks the agent at setup and can change it later. It answers to an alias, `chief` by default, which no agent may use as a handle.

The backend rules live in `lgt/everything.py` (`Everything`, owned by `Orchestrator.everything`), with `lgt/threads.py` for reading other conversations `lgt/check_ups.py` for looking at work unasked and `lgt/schedules.py` for work it repeats. Routes and payloads: `docs/backend-reference.md#everything`.

## The conversation

A `kind="channel"` row with `everything=1` (a partial unique index allows one). It has quiet replies, automatic checkpoints and no handoff. Ordinary routes can't rename, archive, move or change its members (`Orchestrator._assert_ordinary`), and only `/new` works as a command.

Its turns set `Turn.chat_only`, so the CLI gets no tools of its own ([harness adapters](harness-adapters.md#chat-only-turns)), only the two for connected apps. They bypass the `concurrent_runs` semaphore, so a workspace full of running tasks never stops it from replying.

Its agent lends its CLI and model unless the person picks others for Everything alone (`runtime`: harness, model, reasoning effort). `runtime_agent` applies them when a turn is dispatched, so the agent itself and its other conversations don't change. `update` saves the agent, alias, runtime and check-ups.

## Channels and summaries

The person connects channels; none are connected at first. Channels it creates with approval are connected automatically. Connecting requests a summary from the workspace checkpoint summarizer, never from the channel's agents. Summaries run two at a time, start from the previous one, and call no model when nothing is new. The agent asks for a fresh one with `summarize`. The prompt (`_summary_input`) asks for skimmable Markdown: one sentence on what the channel is for, then short headings with bullets.

## Actions

A reply can end with one fenced `lgt-everything` JSON block. `split_actions` removes it, and `_prepare` validates each action: `delegate`, `follow_up`, `read`, `check_later`, `quiet`, `summarize`, `ask`, `propose_channel`, `propose_agent`, `schedule`, `unschedule`. What it started goes in the message's `payload.everything`.

A reply can also be silent: no message, only a `note` entry for the agent's own history. That happens when it only reads, when it is about to correct itself, or when it says `quiet`. `_owed` decides whether silence is allowed. A turn that delivers the person's words, or a result, has to end in a message, and `owes_reply` carries that duty over to the turn a `read`, `summarize` or correction starts.

A rejected action wakes the agent once to correct itself. If the retry is also rejected, the message carries `everything.failed` and the UI says nothing was started, so "On it" never stands over work nobody received.

## Reading threads

A thread is a chain: a request and everything that followed, including progress messages and tool activity the channel folds away. The agent can answer "how is it going?" from two sources, both rendered by `threads.render_log` with edits applied and deleted messages left out:

- Every prompt holds the last 1,000 characters of each open task's thread, how long ago it did anything, and what its runs are doing now, including text not yet in the log. This costs no extra turn.
- `read` fetches up to 12,000 characters of a task's thread, any thread of a connected channel (named by a message number), or a channel's latest messages. `before` pages back. The `read` entry stores only what was asked for. `_threads_for` takes the text from the log for the one prompt that needs it, so other channels' messages never enter this conversation or its checkpoints.

Reading needs a connection; disconnecting a channel ends it at once, for its tasks too. A thread that ran with [focus mode](focus-mode.md) off holds only final replies and tool counts.

## Check-ups

`CheckUps.watch` looks at open tasks in the log every 30 seconds. That is free. It wakes the agent with a `check_up` entry, which costs one turn, only when (`look_around`):

- a look the agent scheduled is due: `check_after` on a task, or `check_later` for something no task will report, such as a release build;
- a task's thread has new messages. The wait doubles after each look at the same task, up to eight times the interval;
- a task showed no sign of life for a whole interval, or is still waiting to start. Any output counts as life, even what focus mode drops. One silence gets one look.

Everything due shares one turn, turns are at least the chosen interval apart (30 minutes by default, 5 minutes to a day), and none starts while Everything is busy. Work that is just running costs nothing. A look that leads to a `read` takes one more turn. `everything_max_rounds` also ends a series of self-scheduled looks.

The entry comes with the new part of each thread. The agent then decides: `quiet` (the usual outcome), a message, or a follow-up to the agent, which can be quiet too. While a check-up runs, `check_ups.running` is true and `activity` is null, so no typing bubble appears for a message that may never come. Turning check-ups off drops the scheduled ones and removes them from the prompt.

## Repeating work

The person asks in the chat ("every weekday at 9, tell me what needs me"). The agent saves a prompt for itself with weekdays and one local time (`schedule`), and a line under its reply shows exactly what was saved. `unschedule` or the panel ends it.

- **When it is due.** Only `counts_from` is stored, and `next_due` works out the next moment after it from the computer's own clock. So it follows a change of time zone or of clocks. `Schedules.watch` looks every 30 seconds, which is free.
- **How it starts.** `_start` adds a `scheduled` inbox entry, queues it and moves `counts_from` in one transaction, so a crash neither loses nor repeats a turn. What is due together shares a turn, and it waits for a reply already being written. It costs one turn, and has a fresh count of automatic rounds.
- **Missed times.** It runs only while the backend does. Whatever was missed is made up once when Lgt opens, and the entry says when it was due. Time spent paused is not made up. Without an agent to run Everything it stays due.
- **What the person hears.** `_owed` is `scheduled`: the turn may open connected apps and hand out work, and `quiet` is allowed, for "only tell me if something broke".
- **Who may set it.** Only a turn that answers the person (`_owed` is `user`), and never one that follows from a connected app, so neither an agent's report nor a mail can make Everything run again and again.

At most 20, each once a day at most. Turning check-ups off doesn't affect it.

## Delegated tasks

`focus` on `delegate` or `follow_up` sets [focus mode](focus-mode.md) for that thread alone (`everything_tasks.focus_mode`; null follows the channel). `focus_for` applies it to the turn being dispatched, also when another agent joins the thread. Deliveries that share a turn get the fuller history if any of them asks for it. A briefing steered into a running turn can't change that turn.

Each task posts its briefing in the target channel as an `everything`-authored message with its own event chain. The chain's active runs and pending deliveries are the task's status (`settle`), which also covers work the agent delegates further. Deliveries from different chains don't share a run (`isolate`), except that a briefing may join what waits before it. Every status change logs an `everything_task` event. A task the person cancels doesn't wake the agent.

Work cut off because Lgt was quit or crashed is different. On the next start `settle` closes each such task with that reason, and `_report_cut_off` names them all in one `task_interrupted` entry, so the agent asks the person once whether to pick them up; nothing restarts by itself. An answer the agent still owed when Lgt was quit joins that entry as `owes_reply`, or arrives alone as `answer_interrupted`.

### A busy agent

A briefing never waits behind other work in its channel (`_expedite`). Only Everything's messages do this; the person's and the agents' own messages queue as before.

1. If the agent has a run there, the briefing is [steered](message-steering.md) into it.
2. If the harness can't take messages during a run, that run is stopped (`_replace`) and a new one starts. It doesn't matter who started the run. A `system` event (`run_replaced`) says so in the channel, the new prompt warns about half-done changes, and a task that was stopped ends as `cancelled` with the reason, without waking Everything.
3. A run that is still starting gets 30 seconds, and a steerable run that refuses gets 5, because it is usually about to end with its answer. A run waiting for a free slot is left alone until it starts.

Tasks for one agent in one message share a turn, so they don't stop each other. Messages the person had queued for that agent join the new run.

A steered or joined briefing runs in another chain. `carry` stores that chain in `carrier_chain_id`, and the task's runs, reports and end are then read from both chains.

## Hearing back

What the agent needs to know arrives as `everything_inbox` events, which queue a delivery but aren't conversation: `report`, `mention`, `task_finished`, `task_failed`, `task_interrupted`, `answer_interrupted`, `summary`, `read`, `check_up`, `scheduled`, `action_error`. A `note` is history only and wakes nobody.

- **Agents** write the alias in their reply. That works only in connected channels or on a task Everything gave them; otherwise a `system` event says it wasn't notified.
- **The person** can use the alias in any channel or DM. Only that message is shared. The channel's primary isn't dispatched unless another agent is mentioned too.
- Everything always replies in its own conversation.

`everything_max_rounds` (default 8) limits how many automatic rounds can follow one message from the person.

## Steps that wait for the person

A change in a connected app (`payload.everything.changes`) and work that follows from what an app returned (`held`) are cards under the reply. `approve_request` and `decline_request` answer them, once. The answer is an `everything_response` whose `proposal_id` is the card's `request_id`; a change gets a second one with its outcome. Why they wait: [Connected apps](connections.md#everything-in-the-apps).

## Questions and proposals

`ask` shows a card; the answer is an ordinary message with `answers_seq`. A proposal creates nothing until the person approves it, with their edits. Approval checks everything before creating anything, connects the new channel and starts its optional first task. Decisions are `everything_response` events.

## UI (`desktop/src/features/everything/`)

- `EverythingSetup.tsx` (`#/everything`): agent, channels, alias.
- `EverythingScreen.tsx`: the conversation. `lib/everything.ts` (`buildChat`, `taskView`) turns the log into bubbles and hides inbox, task and run events. `Timeline` still owns scrolling, paging and read state, through its `render` prop.
- Receipts: the person's latest message shows **Delivered**, then **Seen** with the time once the run that picked it up is running. The typing bubble starts then too. Its text comes from `activity.phase` in the `everything` frame (`Everything._activity` follows the trigger and the streamed reply), worded by `activityLines`; a long step moves on to a second line, such as "Looking through your channels". A message waiting behind another reply keeps **Delivered** and a Cancel button.
- `TaskChip.tsx`: one capsule per task, under each message that started or continued it, with the channel and status. Its fill, `--chat-task`, is a step off the bubble's. Several sit side by side and wrap when they don't fit. Hover or keyboard focus grows one into a small card with the title, agent and activity or error; it covers what follows, so the chat never moves. Beside others the card opens below them all (`grow` measures where), so it never covers a neighbour. Live activity comes from the `everything` frame, the final status from the log.
- `ChannelPanel.tsx`: a chip opens its channel beside the chat, with a live timeline, threads and composer (`useConversation`).
- `EverythingPanel.tsx`: connected channels, agent and alias. A channel row shows two lines on what the channel is for (its purpose, or the summary's first paragraph) and when the summary was updated. **Show summary** opens the rest as Markdown; summaries written before 2026-12-25 are plain paragraphs. The ⋯ menu holds **Open channel**, **Update summary** and **Disconnect**, and a failed summary shows its error with **Try again**. A button leads to the rest of its settings.
- `features/settings/EverythingSettings.tsx` (`#/settings/everything`, also in the header's ⋯ menu): agent, alias, backend, model, reasoning, check-ups and channels. Every change is saved at once and shown when the `everything` frame arrives.
- `RepeatingWork.tsx`: the list in the panel and in Settings, with Pause or Resume and a Delete that asks first. Other changes are made in the chat. `ScheduleNotes` is the line under a reply, which opens the panel. Both are hidden when the backend has no `schedules`. On phones the buttons are 44px and always visible.
- Check-ups leave no trace in the chat unless the agent writes. The header says **Checking on work** meanwhile. A failed one shows "Couldn't check on work" (`buildChat`, `checkUp`).
- `QuestionCard.tsx`, `ProposalCard.tsx`: the cards.
- `AppCards.tsx`: `AppLooks`, the "Looked in Gmail" line that opens to what was asked; `ChangeCard`, a change with every argument in full, **Approve** and **Not now**, then its outcome; `HeldWorkCard`, the briefing with **Start**. While it is in an app the typing bubble says so (`looking`).

The sidebar pins it above the other rows and leaves it out of Channels. Composers elsewhere suggest the alias, in DMs too.

**On phones** the side channel and the settings panel are full-screen sheets that close with ×, a right swipe or Android Back. The header stays on one row, cards stack their fields and long ones scroll inside, controls are at least 44px, and tapping a bubble shows its Reply and Save actions, which appear on hover elsewhere. A first tap on a task's capsule grows it and a second opens the channel. Settings → Everything stacks into one column with 44px rows.

## Related

- [Focus mode](focus-mode.md) — what a thread keeps, chosen per task.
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
