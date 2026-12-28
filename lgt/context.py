from __future__ import annotations

import html
import json
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import TYPE_CHECKING

from .models import Agent, Channel, Event, Session, SessionMode
from .replies import render_reply

if TYPE_CHECKING:
    from .store import Store


def render_tool_summary(counts: dict[str, int]) -> str:
    names = ", ".join(
        f"{name} x{count}" if count > 1 else name
        for name, count in sorted(counts.items())
    )
    return f"(ran {sum(counts.values())} tools: {names})"


def steered_seqs(events: list[Event], agent_id: str) -> dict[int, int]:
    """Map steered message seqs to the edit cutoffs captured in their prompts."""
    # Older receipts only recorded the acknowledgement sequence.
    return {event.payload["target_seq"]: event.payload.get("edits_through_seq", event.seq)
            for event in events
            if event.kind == "delivery_steered" and event.payload.get("agent_id") == agent_id}


def _message_lines(store: Store, event: Event, label: str, edit: dict) -> list[str]:
    text = edit.get("text", event.payload.get("text", ""))
    lines = [f"[{label}] {render_reply(event.payload.get('reply'))}{text}"]
    for attachment in event.payload.get("attachments", ()):
        lines.append(_attachment_line(store, attachment))
    if event.payload.get("everything"):
        from .everything import describe_meta
        lines.extend(describe_meta(event.payload["everything"]))
    return lines


def _event_lines(store: Store, event: Event, label: str, edit: dict) -> list[str]:
    """What one event adds to the rendered log. Tool calls are counted per run instead."""
    payload = event.payload
    if event.kind == "message":
        return [] if edit.get("deleted", False) else _message_lines(store, event, label, edit)
    if event.kind == "tool_summary":
        return [f"[{label}] {render_tool_summary(payload['tools'])}"]
    if event.kind == "system":
        return [f"[system] {payload.get('text', '')}"]
    if event.kind in {"everything_inbox", "everything_response"}:
        from .everything import describe_event
        return [describe_event(event)]
    if event.kind == "cwd_changed":
        return [f"[system] The channel working directory is now {payload['cwd']}"]
    if event.kind == "member_added":
        return [f"[system] {payload['handle']} joined the channel"]
    if event.kind == "member_removed":
        return [f"[system] {payload['handle']} left the channel"]
    if event.kind == "ownership_changed":
        return [f"[system] Channel ownership assigned to {payload.get('primary_handle', payload['primary_agent_id'])}"]
    if event.kind == "agent_transfer":
        return [f"[system] {payload['mode']} {payload['status']}: {payload['source']} to {', '.join(payload['targets'])}"]
    return []


def _tool_key(event: Event) -> str:
    return event.run_id or f"author:{event.author_id}"


def _tool_name(event: Event) -> str:
    return str(event.payload.get("tool", event.payload.get("name", "tool")))


def render_delta(
    store: Store, agent_id: str, channel_id: str,
    from_seq: int, to_seq: int, mode: SessionMode,
    *, edits_through_seq: int | None = None, deferred_seqs: frozenset[int] = frozenset(),
    focus_mode: bool | None = None,
) -> str:
    """Render a log range with current edits, optionally deferring pending DM requests.

    ``focus_mode`` is the turn's own setting when it differs from the channel's.
    """
    channel = store.get_channel(channel_id)
    all_events = store.events(channel_id, to_seq=to_seq)
    edit_events = all_events
    if edits_through_seq is not None and edits_through_seq > to_seq:
        edit_events = all_events + store.events(channel_id, from_seq=to_seq + 1, to_seq=edits_through_seq)
    edits: dict[int, dict] = {}
    for event in edit_events:
        if event.kind == "message_edit":
            target = event.payload["target_seq"]
            edits.setdefault(target, {}).update(event.payload)
    # A resumed session already holds the messages steered into its runs.
    steered = steered_seqs(all_events, agent_id) if mode == "resume" else {}

    focus = channel.focus_mode if focus_mode is None else focus_mode
    first_deferred = min(deferred_seqs, default=to_seq + 1)
    selected = []
    for event in all_events:
        if not from_seq <= event.seq <= to_seq or event.seq in deferred_seqs:
            continue
        # Quiet turns rebuild the visible transcript every time. A cold Focus
        # turn can also read its agent's own history beyond the cursor because
        # the next resume already omits those messages and tools.
        if event.seq >= first_deferred and focus and not (
            mode == "cold" and event.author_kind == "agent" and event.author_id == agent_id
            and event.kind in {"message", "tool_call", "tool_summary"}
        ):
            continue
        selected.append(event)
    tools: dict[str, Counter[str]] = {}
    for event in selected:
        if event.kind == "tool_call" and not (
            mode == "resume" and event.author_id == agent_id
        ):
            tools.setdefault(_tool_key(event), Counter())[_tool_name(event)] += 1

    handles = {agent.agent_id: agent.handle for agent in store.list_agents()}
    lines: list[str] = []
    emitted_tools: set[str] = set()
    for event in selected:
        label = event.payload.get("author_handle", handles.get(event.author_id, event.author_id))
        own = mode == "resume" and event.author_kind == "agent" and event.author_id == agent_id
        if event.kind == "tool_call":
            key = _tool_key(event)
            if key in tools and key not in emitted_tools:
                emitted_tools.add(key)
                lines.append(f"[{label}] {render_tool_summary(tools[key])}")
        elif not (own and event.kind in {"message", "tool_summary"}) and event.seq not in steered:
            lines.extend(_event_lines(store, event, label, edits.get(event.seq, {})))

    name = html.escape(channel.name, quote=True)
    return f'<channel name="{name}" new_since="{from_seq - 1}">\n' + "\n".join(lines) + "\n</channel>"


def render_steer(
    store: Store, channel_id: str, seq: int, *, edits_through_seq: int | None = None,
) -> str:
    """Input for a message steered into a running turn, with edits made while it was queued."""
    channel = store.get_channel(channel_id)
    message = store.get_event(channel_id, seq)
    edit: dict = {}
    for event in store.events(channel_id, from_seq=seq + 1, to_seq=edits_through_seq):
        if event.kind == "message_edit" and event.payload["target_seq"] == seq:
            edit.update(event.payload)
    handles = {agent.agent_id: agent.handle for agent in store.list_agents()}
    label = message.payload.get("author_handle", handles.get(message.author_id, message.author_id))
    name = html.escape(channel.name, quote=True)
    note = ("The user sent this message while you were working. It is part of your "
            "current task: take it into account, adjust what you are doing if it asks you to, "
            "and continue.") if message.author_kind == "human" else (
        f"@{html.escape(label)} sent this message while you were working. Handle it in this turn: adjust what "
        "you are doing if it changes that work, otherwise finish both.")
    return (
        f"<steering>\n{note}\n</steering>\n"
        f'<channel name="{name}" new_since="{seq - 1}">\n'
        + "\n".join(_message_lines(store, message, label, edit)) + "\n</channel>"
    )


def _attachment_line(store: Store, attachment: dict) -> str:
    # The payload keeps metadata only; the stored path is resolved at render
    # time so the log never depends on where the data directory lives.
    try:
        path = store.get_attachment(attachment["attachment_id"]).path
    except KeyError:
        path = "unavailable"
    return (f"  (attached {attachment['filename']}, {attachment['media_type']}, "
            f"{attachment['size_bytes']} bytes, at {path})")


def rendered_contribution(event: Event) -> int:
    """Count prompt content, excluding raw tool output and bookkeeping."""
    if event.kind == "message":
        return len(f"[{event.author_id}] {event.payload.get('text', '')}\n")
    if event.kind == "tool_call":
        return len(f"[{event.author_id}] (tool: {event.payload.get('tool', event.payload.get('name', 'tool'))})\n")
    if event.kind == "tool_summary":
        return len(f"[{event.author_id}] {render_tool_summary(event.payload['tools'])}\n")
    if event.kind == "system":
        return len(f"[system] {event.payload.get('text', '')}\n")
    return 0


@dataclass(frozen=True)
class SessionPlan:
    mode: SessionMode
    start_seq: int
    session: Session | None
    summary: str | None


def resolve_session(
    store: Store,
    agent: Agent,
    channel: Channel,
    end_seq: int,
    artifact_exists: Callable[[str, str], bool],
    ttl_seconds: float | None,
    *, history_end_seq: int | None = None,
) -> SessionPlan:
    session = store.get_session(agent.agent_id, channel.channel_id)
    events = store.events(channel.channel_id, to_seq=end_seq)
    if history_end_seq is None:
        history_end_seq = end_seq
    # Native CLI sessions retain intermediate text and raw tools. A quiet turn
    # must rebuild from the user-visible log rather than inherit that history.
    if not channel.focus_mode:
        return cold_plan(events, history_end_seq=history_end_seq)
    if session is not None:
        valid = (
            session.last_run_status == "clean"
            and session.harness == agent.harness
            and session.config_fingerprint == agent.fingerprint()
            and session.cwd == channel.cwd
            and session.last_seen_seq <= history_end_seq
            and bool(session.harness_session_id)
        )
        if valid:
            valid = artifact_exists(session.harness_session_id, channel.cwd)
        if valid and ttl_seconds is not None:
            last_used = datetime.fromisoformat(session.last_used_at)
            valid = (datetime.now(timezone.utc) - last_used).total_seconds() <= ttl_seconds
        if valid:
            # A steered prompt only saw edits through its captured cutoff.
            steered = steered_seqs(events, agent.agent_id)
            valid = not any(
                event.seq > session.last_seen_seq
                and (
                    event.kind == "context_reset"
                    or (event.kind == "channel_changed" and "focus_mode" in event.payload)
                    or (event.kind == "message_edit"
                        and (event.payload["target_seq"] <= session.last_seen_seq
                             or event.seq > steered.get(event.payload["target_seq"], event.seq)))
                )
                for event in events
            )
        if valid:
            return SessionPlan("resume", session.last_seen_seq + 1, session, None)

    return cold_plan(events, history_end_seq=history_end_seq)


def cold_plan(events: list[Event], *, history_end_seq: int | None = None) -> SessionPlan:
    """Choose the newest valid checkpoint, optionally only among those covering no more than ``history_end_seq``."""
    end_seq = max((e.seq for e in events), default=0)
    reset_seq = max((e.seq for e in events if e.kind == "context_reset"), default=0)
    edits = [(e.seq, e.payload["target_seq"]) for e in events if e.kind == "message_edit"]
    checkpoints = [
        e for e in events
        if e.kind == "context_checkpoint"
        and reset_seq <= e.payload.get("covers_through_seq", -1) <= end_seq
        and e.seq > reset_seq
    ]
    plan = SessionPlan("cold", reset_seq + 1, None, None)
    stale_legacy = False
    for checkpoint in sorted(checkpoints, key=lambda e: e.seq):
        covers = checkpoint.payload["covers_through_seq"]
        edits_through = checkpoint.payload.get("edits_through_seq")
        if edits_through is None:
            # A legacy summary only saw edits through its covered prefix. Later
            # legacy summaries may have inherited it via the rolling prompt.
            stale_legacy = stale_legacy or any(
                covers < seq < checkpoint.seq and reset_seq < target <= covers
                for seq, target in edits
            )
            if stale_legacy:
                continue
            edits_through = checkpoint.seq
        if history_end_seq is not None and covers > history_end_seq:
            continue
        if not any(seq > edits_through and target <= covers for seq, target in edits):
            plan = SessionPlan("cold", covers + 1, None, checkpoint.payload["summary"])
    return plan


def rendered_size(store: Store, channel_id: str, from_seq: int, to_seq: int) -> int:
    rendered = render_delta(store, "", channel_id, from_seq, to_seq, "cold")
    return len(rendered.split("\n", 1)[1].rpartition("\n")[0])


class ContextMeter:
    """The size of a channel's next cold rebuild, the same as ``rendered_size`` from its start.

    Reads the log once and then follows it event by event, so a long channel costs
    no more per event than a new one. An edit, checkpoint or reset can change any
    earlier part, so it needs a new meter.
    """

    def __init__(self, store: Store, channel_id: str) -> None:
        self.store = store
        self.seq = 0
        self._chars = 0
        self._lines = 0
        self._tools: dict[str, Counter[str]] = {}
        events = store.events(channel_id)
        start_seq = cold_plan(events).start_seq
        edits: dict[int, dict] = {}
        for event in events:
            if event.kind == "message_edit":
                edits.setdefault(event.payload["target_seq"], {}).update(event.payload)
        for event in events:
            if event.seq >= start_seq:
                self.add(event, edits.get(event.seq))
            self.seq = event.seq

    @property
    def size(self) -> int:
        return self._chars + max(0, self._lines - 1)

    def add(self, event: Event, edit: dict | None = None) -> None:
        self.seq = event.seq
        label = event.payload.get("author_handle") or self._handle(event.author_id)
        if event.kind == "tool_call":
            counts = self._tools.setdefault(_tool_key(event), Counter())
            if counts:
                self._chars -= len(render_tool_summary(counts))
            else:
                self._chars += len(f"[{label}] ")
                self._lines += 1
            counts[_tool_name(event)] += 1
            self._chars += len(render_tool_summary(counts))
            return
        lines = _event_lines(self.store, event, label, edit or {})
        self._chars += sum(map(len, lines))
        self._lines += len(lines)

    def _handle(self, author_id: str) -> str:
        try:
            return self.store.get_agent(author_id).handle
        except KeyError:
            return author_id


def render_turn(
    store: Store, agent: Agent, channel: Channel, plan: SessionPlan, end_seq: int,
    delivery_seqs: tuple[int, ...] = (), *, deferred_seqs: frozenset[int] = frozenset(),
) -> str:
    delta = render_delta(
        store, agent.agent_id, channel.channel_id, plan.start_seq, end_seq, plan.mode,
        deferred_seqs=deferred_seqs, focus_mode=channel.focus_mode,
    )
    if plan.summary:
        delta = f"<context_checkpoint>\n{plan.summary}\n</context_checkpoint>\n{delta}"
    if not channel.focus_mode:
        delta = (
            "<response_mode>\n"
            "Work autonomously until the assigned task is complete or you need the user's input. "
            "Return the completed result, or ask the necessary question as your final reply. "
            "Omit progress narration. Include any delegation or handoff in your final reply.\n"
            "</response_mode>\n" + delta
        )
    if channel.kind == "dm":
        return delta
    members = {m["member_id"] for m in store.members(channel.channel_id) if m["member_kind"] == "agent"}
    roster = [{"agent_id": a.agent_id, "handle": a.handle, "description": a.description}
              for a in store.list_agents() if a.agent_id in members]
    state = {"primary_agent_id": channel.primary_agent_id, "ownership_version": channel.ownership_version,
             "allow_handoff": channel.allow_handoff,
             **store.routing_state(channel.channel_id), "agents": roster}
    edits: dict[int, dict] = {}
    # A resumed session can already have seen a queued message as background
    # during a different task's turn. Its delivery, not the history cursor,
    # makes it an assignment now. Keep resets and cold rebuild bounds intact.
    assignment_start_seq = 1 if plan.mode == "resume" else plan.start_seq
    for event in store.events(channel.channel_id, to_seq=end_seq):
        if event.kind == "message_edit":
            edits.setdefault(event.payload["target_seq"], {}).update(event.payload)
        elif event.kind == "context_reset":
            assignment_start_seq = max(assignment_start_seq, event.seq + 1)
    state["assigned_messages"] = [
        {"seq": seq, "author_id": message.author_id,
         "text": edits.get(seq, {}).get("text", message.payload.get("text", "")),
         **({"reply": message.payload["reply"]} if message.payload.get("reply") else {}),
         "transfer": message.payload.get("transfer"),
         "transfers": message.payload.get("transfers", [])}
        for seq in delivery_seqs if assignment_start_seq <= seq <= end_seq and not edits.get(seq, {}).get("deleted")
        for message in [store.get_event(channel.channel_id, seq)]
    ]
    instructions = (
        "You are a member of this channel. Handle requests within your capabilities. "
        "The backend owns channel-wide conversation ownership. Task completion never changes it. "
        "For work requiring another listed agent, include <@agent_id:delegation> in your message, "
        "followed by the task and relevant context. Use the exact agent_id from the roster. "
        "For example: I reviewed the request. <@agent_id:handoff> Please implement the change. "
        "The backend processes these markers only after the message is complete. "
        "You may delegate to multiple agents in one message, but request at most one handoff. "
        "Each recipient receives the full message. Code examples do not trigger transfers. "
        "Delegation keeps the primary owner; ordinary @mentions also delegate. "
        "When another agent assigns you work through a handoff, delegation, or direct mention, "
        "report back to that requesting agent when you finish or become blocked. "
        "Identify the requester from the assigned message's author_id, not the current primary. "
        "Send the result in a completed channel message containing <@requester_agent_id:delegation>, "
        "replacing requester_agent_id with the requester's exact agent_id from the roster. "
        "Put the marker in normal prose, outside code or quotes, so the requester is actually pinged; "
        "an unaddressed channel update does not deliver the result to them. "
        "Include the original task, outcome, changed paths, validation, and any blockers or next steps. "
        "This report-back rule applies equally to handoffs and delegations; use delegation for the "
        "result so reporting back does not itself change channel ownership. "
        "If further work or clarification is needed from another agent, explicitly ping that agent again. "
        "A completion report or acknowledgment is not a new task: do not ping back merely to acknowledge it. "
        "Only send another ping when there is actionable follow-up, to avoid notification loops. "
        "Only the current primary may use <@agent_id:handoff> when allow_handoff is true, "
        "to transfer the user's task and ownership. The receiver accepts when its harness starts the turn. "
        "If this turn receives a handoff, you become primary at turn start unless a newer selection superseded it. "
        "If handoff is disabled, delegate. Do not execute tasks outside your capabilities. "
        "Include relevant paths, decisions, constraints, and attachment references in the transfer text. "
        "Use only agents in the roster. Act on assigned_messages; other channel messages provide background.\n"
    )
    return f"<channel_routing>\n{instructions}{json.dumps(state, ensure_ascii=False)}\n</channel_routing>\n{delta}"
