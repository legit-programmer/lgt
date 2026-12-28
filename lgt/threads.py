"""Plain-text views of a channel's log for Everything, which is not a member there.

A thread is everything that followed from one message: its chain. It is named by
the seq of any of its messages, and holds the agents' progress and tool activity
that the channel itself folds away.
"""

from __future__ import annotations

from collections.abc import Iterable
from datetime import datetime
from typing import Any

from .context import render_tool_summary
from .models import Event
from .store import Store

#: Tool calls listed by name in a row before the rest are only counted.
LISTED_TOOLS = 6


def clip(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[:limit].rstrip() + "\ntruncated.."


def local_time(ts: str) -> str:
    return datetime.fromisoformat(ts).astimezone().strftime("%d %b %H:%M")


def _tool_line(calls: list[Event]) -> str:
    named = []
    for call in calls[-LISTED_TOOLS:]:
        name = str(call.payload.get("tool", call.payload.get("name", "tool")))
        detail = str(call.payload.get("summary") or call.payload.get("label") or "").replace("\n", " ")
        named.append(clip(f"{name}: {detail}" if detail and detail != name else name, 160).replace("\n", " "))
    earlier = len(calls) - len(named)
    return ("ran " + (f"{earlier} earlier tools, then " if earlier else "") + "; ".join(named))


def render_log(
    store: Store, channel_id: str, *, chains: Iterable[int] | None = None, after: int = 0, before: int | None = None,
    limit: int, message_limit: int,
) -> str:
    """The newest messages that fit in ``limit`` characters, oldest first.

    ``chains`` keeps only those threads and adds their tool activity. Without
    it, each message names the thread it belongs to. ``after`` and ``before``
    are exclusive seqs. Edits apply and deleted messages stay out.
    """
    wanted = None if chains is None else set(chains)
    handles = {agent.agent_id: agent.handle for agent in store.list_agents(include_retired=True)}
    edits: dict[int, dict[str, Any]] = {}
    roots: dict[int, int] = {}
    selected: list[Event] = []
    for event in store.events(channel_id):
        if event.kind == "message_edit":
            edits.setdefault(event.payload["target_seq"], {}).update(event.payload)
        if event.kind == "message":
            roots.setdefault(event.chain_id, event.seq)
        if event.seq > after and (before is None or event.seq < before) and (
                wanted is None or event.chain_id in wanted):
            selected.append(event)

    lines: list[tuple[int, str]] = []
    calls: list[Event] = []

    def flush() -> None:
        if calls:
            label = handles.get(calls[0].author_id, calls[0].author_id)
            lines.append((calls[0].seq, f"[{local_time(calls[-1].ts)}] {label} {_tool_line(calls)}"))
            calls.clear()

    for event in selected:
        if event.kind == "tool_call":
            if wanted is not None:
                if calls and calls[0].run_id != event.run_id:
                    flush()
                calls.append(event)
            continue
        label = event.payload.get("author_handle", handles.get(event.author_id, "user"
                                  if event.author_kind == "human" else event.author_id))
        text = None
        if event.kind == "message":
            edit = edits.get(event.seq, {})
            if edit.get("deleted"):
                continue
            thread = f", thread #{roots[event.chain_id]}" if wanted is None else ""
            text = f"#{event.seq} [{local_time(event.ts)}{thread}] {label}: " + clip(
                edit.get("text", event.payload.get("text", "")), message_limit)
        elif event.kind == "tool_summary" and wanted is not None:
            text = f"[{local_time(event.ts)}] {label} {render_tool_summary(event.payload['tools'])}"
        elif event.kind == "run_status" and event.payload.get("status") in {"failed", "cancelled"}:
            who = handles.get(event.payload.get("agent_id"), "agent")
            text = f"[{local_time(event.ts)}] {who}'s turn " + (
                "was stopped" if event.payload["status"] == "cancelled"
                else clip(event.payload.get("text") or "failed", 300))
        elif event.kind == "system" and event.payload.get("text"):
            text = f"[{local_time(event.ts)}] system: {clip(event.payload['text'], 300)}"
        if text is not None:
            flush()
            lines.append((event.seq, text))
    flush()

    kept: list[str] = []
    size = 0
    for index in range(len(lines) - 1, -1, -1):
        seq, text = lines[index]
        if kept and size + len(text) > limit:
            kept.append(f"(older messages omitted; read again with before={lines[index + 1][0]} for them)")
            break
        kept.append(clip(text, limit))
        size += len(text) + 1
    return "\n".join(reversed(kept))


def thread_chain(store: Store, channel_id: str, seq: int) -> int:
    """The chain a message belongs to; raises KeyError for a seq the channel doesn't have."""
    return store.get_event(channel_id, seq).chain_id
