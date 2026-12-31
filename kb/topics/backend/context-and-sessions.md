---
id: 20261008-context-and-sessions
title: Context and sessions
tags: [backend, context]
created: 2026-10-08
updated: 2026-12-28
related: [20261008-run-lifecycle, 20261008-mutable-channel-cwd, 20261008-glossary, 20261008-live-state, 20261012-message-replies, 20261025-focus-mode, 20261208-message-steering, 20261224-everything]
summary: How a turn's prompt is rendered from the log, when a harness session is resumed versus rebuilt cold, how resets and edits invalidate sessions, and how checkpoints summarize old context.
---

# Context and sessions

> Summary: How a turn's prompt is rendered from the log, when a harness session is resumed versus rebuilt cold, how resets and edits invalidate sessions, and how checkpoints summarize old context.

## Rendering (`lgt/context.py`)

`render_delta(store, agent_id, channel_id, from_seq, to_seq, mode)` produces this shape:

```
<channel name="…" new_since="N">
[author] text
  (attached file.png, image/png, 1234 bytes, at C:/…/attachments/…/file.png)
[coder] (ran 3 tools: bash, edit x2)
[system] The channel working directory is now …
</channel>
```

- Edits are applied as of `to_seq` by default. The checkpoint renderer can look through a later captured sequence for edits to messages within the requested range. Deleted messages are skipped.
- Replies carry a text-only, bounded snapshot as labeled reference context before the actual reply, even when the source is outside this delta. Channel `assigned_messages` includes the same quote metadata.
- Tool calls collapse to one line per run, and raw tool output is never rendered. Quiet `tool_summary` events render the same names/counts line.
- In `resume` mode, the agent's own messages and tools are omitted, because its session already has them. So are messages steered into its runs (`steered_seqs` over `delivery_steered` events); see [Message steering](message-steering.md).
- `cwd_changed`, `member_added`, `member_removed` and `system` events render as `[system]` lines.
- Attachment paths are resolved at render time, so the log never stores data-directory paths.
- `render_turn` prepends `<context_checkpoint>` summary text when the plan uses a checkpoint.
- Channel turns also prepend `<channel_routing>` with current primary, handoff policy, member handles/IDs/descriptions, and `assigned_messages` for the delivered queue batch. Assigned text and quote metadata respect the turn's snapshot end, edits, deletion and context-reset boundaries. On resume, a delivered assignment may precede the history cursor because an earlier turn saw the message as background without being assigned it. Render the batch's assignments independently of that cursor; do not replay the old transcript delta. Cold turns keep their existing reset/checkpoint bounds. DMs omit channel-routing metadata.
- When a DM has pending requests after the delivered batch, the prompt omits those requests and the consumed history cursor stops before the first one. Cold prompts keep the previous run's visible output in log order. A cold prompt uses a checkpoint only if its covered range fits within the cursor bound. Session validation, edits and steering receipts still use the full dispatch snapshot. Whether other events past the cursor show now or on the next resume follows the turn's own Focus setting, which Everything can choose per thread.
- Ownership and transfer events render as system history. Ownership notices save the selected handle so later renaming cannot change historical prompts. Transfer envelopes are explicit messages; ordinary agent mentions delegate.

Quiet turns prepend `<response_mode>` with autonomous-work/final-reply instructions for channels and DMs. Only retained final messages and tool summaries enter quiet history; native CLI sessions are not reused. See [Focus mode](focus-mode.md).

Channel instructions require agents to report completed or blocked work back to the requesting assigned-message author with an explicit `<@requester_agent_id:delegation>` marker. This applies to handoffs, delegations, and direct mentions, preserves ownership, and includes results, validation, and next steps. Further actionable requests must ping their recipient again; completion reports and acknowledgments do not require another ping. These instructions refresh on cold and resumed channel turns.

## Resume or cold (`resolve_session`)

A stored session resumes only if all of these hold:

- Focus mode is on; quiet turns always rebuild cold from retained history;
- `last_run_status` is `clean`;
- the harness is unchanged;
- the agent config fingerprint (harness, model, explicit reasoning effort, system prompt, tools, permissions and argv) is unchanged;
- the session cwd equals the channel's cwd;
- `last_seen_seq <= end_seq`;
- the harness artifact still exists (`artifact_exists`, for example Codex's rollout file under `CODEX_HOME/sessions`);
- the session is within `session_ttl_seconds`, when one is set;
- no `context_reset` or focus-setting change happened, and no edit touched a seq the session had already seen. For a steered message, this includes edits after the prompt was captured even if the harness was still acknowledging it.

Otherwise `cold_plan` starts from the newest valid checkpoint, or from the event after the last reset. Custom harnesses (protocol v1) always run cold.

Fresh context and `/new` keep earlier messages in scrollback and close out their pending deliveries. Dispatched turns keep the prompts they captured. See [Dispatch and queue](dispatch-and-queue.md#fresh-context) for cancellation and steering behavior at the reset boundary.

## Checkpoints

- Every rendered append updates `channels.rendered_chars_since_checkpoint`.
- After a completed run, when the counter passes `checkpoint_threshold`, `_maybe_checkpoint` keeps a tail of about `checkpoint_tail_chars` and asks the summarizer to compress the rest into at most `checkpoint_summary_chars`.
- Checkpoint coverage stops before the earliest pending delivery in the current raw tail, including a steer awaiting acknowledgement. Later checkpoints can advance once that delivery leaves the queue.
- If an older checkpoint already covers a queued assignment, cold dispatch uses the newest valid checkpoint before the assignment or starts at the current context boundary.
- `CLISummarizer` (`lgt/summarizer.py`) tries the workspace's selected CLI first, then the other one. `Orchestrator.checkpoint_summarizer` reads the selection from the `workspace_settings` table: Claude with `checkpoint_claude_model` until the user picks another in Settings → Checkpoints (`PATCH /workspace/settings`). A null model means the harness's configured model; the fallback always uses its configured model.
- The result is appended as `context_checkpoint` with `covers_through_seq` for the summarized prefix and `edits_through_seq` for the captured edit cutoff. A reset or an edit to a covered message during generation discards the result. Later edits to covered messages invalidate the checkpoint, while edits to raw-tail messages are applied when that tail is rendered.
- Older checkpoints use `covers_through_seq` as their edit cutoff. Cold rebuilds skip a legacy summary if it missed an edit to a covered message or could have inherited the omission from an earlier summary.
- Checkpoints only run when `checkpoint_mode` is `cli`.

## Context stats

`Orchestrator.context_stats` reports, for one agent and channel:
- `mode` and `start_seq`;
- `messages_in_context`;
- `context_tokens` and `model_context_window`, from the latest run in the current context;
- `checkpoint_seq`.

A reset, a cwd change or an earlier edit makes the usage numbers unknown (null). They are pushed as `context` frames.

## Everything's prompt

Everything's turns use `Everything.render_turn`: its instructions, a JSON state (connected channels, tasks, agents, harnesses) its history, and the text behind new `read` and `check_up` entries, which is rendered for that prompt only. The session is always cold, and checkpoints are always automatic. In a channel working on a task, `member_note` tells the agent how to reach the alias.

## Related

- [Message replies](message-replies.md) — source snapshots, selection and truncation.

- [Run lifecycle](run-lifecycle.md) — where sessions are marked clean or dirty.
- [Mutable channel cwd](../decisions/mutable-channel-cwd.md) — why a cwd change forces cold rebuilds.
- [Glossary](../overview/glossary.md) — resume, cold, checkpoint.
- [Live state](live-state.md) — the `context` frame.
- [Everything](everything.md) — the cross-channel conversation.
