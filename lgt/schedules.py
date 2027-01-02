"""Work the person asked Everything to repeat, such as a check every morning.

A schedule is a prompt, the weekdays it applies to and a local time. A timer
looks every ``TICK_SECONDS``, which is free, and hands what is due to the agent
as ``scheduled`` inbox entries. Only the time of the last turn is stored and the
next one is worked out from it, so a schedule follows the computer's clock and
time zone, and time missed while Lgt was closed is made up once, not once a day.
"""

from __future__ import annotations

import asyncio
import logging
import re
from datetime import datetime, time, timedelta, timezone
from typing import TYPE_CHECKING, Any

from .models import WorkspaceError, new_id
from .threads import local_time

if TYPE_CHECKING:
    from .everything import Everything

log = logging.getLogger(__name__)

TICK_SECONDS = 30
DAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
MAX_SCHEDULES = 20
MAX_TITLE_CHARS, MAX_PROMPT_CHARS = 120, 4000
#: A turn that starts later than this is told when it was due.
LATE = timedelta(minutes=5)

_TIME = re.compile(r"([01]?\d|2[0-3]):([0-5]\d)")
_CHOICE = ("title", "prompt", "days", "time", "paused")


def clean_days(value: Any) -> list[str]:
    """Weekdays in order; every day when none are named."""
    if value is None or value == []:
        return list(DAYS)
    if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
        raise WorkspaceError("days must be a list of weekdays")
    named = {item.strip().lower()[:3] for item in value}
    if named - set(DAYS):
        raise WorkspaceError(f"days must be among {', '.join(DAYS)}")
    return [day for day in DAYS if day in named]


def clean_time(value: Any) -> str:
    match = _TIME.fullmatch(value.strip()) if isinstance(value, str) else None
    if match is None:
        raise WorkspaceError("time must be a 24-hour local time such as 09:00")
    return f"{int(match[1]):02d}:{match[2]}"


def next_due(days: list[str], at: str, after: datetime) -> datetime:
    """The first moment after ``after`` that is ``at`` on one of ``days``, by this computer's clock."""
    clock = time.fromisoformat(at)
    today = after.astimezone().date()
    for offset in range(9):
        day = today + timedelta(days=offset)
        due = datetime.combine(day, clock).astimezone()
        if DAYS[day.weekday()] in days and due > after:
            return due.astimezone(timezone.utc)
    raise ValueError("a schedule needs at least one day")


def describe(schedule: dict[str, Any]) -> str:
    days = schedule["days"]
    when = ("every day" if len(days) == 7 else "weekdays" if days == list(DAYS[:5])
            else "weekends" if days == list(DAYS[5:]) else ", ".join(day.capitalize() for day in days))
    return f"{when} at {schedule['time']}"


class Schedules:
    def __init__(self, everything: Everything) -> None:
        self.everything = everything
        self.store = everything.store
        self.now = lambda: datetime.now(timezone.utc)

    # -- What is saved -----------------------------------------------------

    def due_at(self, schedule: dict[str, Any]) -> datetime | None:
        if schedule["paused"]:
            return None
        return next_due(schedule["days"], schedule["time"], datetime.fromisoformat(schedule["counts_from"]))

    def state(self) -> list[dict[str, Any]]:
        return [{**{key: schedule[key] for key in ("schedule_id", *_CHOICE, "last_at")},
                 "next_at": due.isoformat() if (due := self.due_at(schedule)) else None}
                for schedule in self.store.everything_schedules()]

    def prepare(self, changes: dict[str, Any], schedule_id: str | None = None) -> dict[str, Any]:
        """A new or changed schedule, checked and ready for ``save``."""
        if schedule_id is None:
            current = {"schedule_id": new_id(), "days": None, "paused": False}
        else:
            current = {key: value for key, value in self.store.get_everything_schedule(schedule_id).items()
                       if key in ("schedule_id", *_CHOICE)}
        wanted = {**current, **{key: value for key, value in changes.items() if key in _CHOICE and value is not None}}
        for key, limit in (("title", MAX_TITLE_CHARS), ("prompt", MAX_PROMPT_CHARS)):
            text = wanted.get(key)
            if not isinstance(text, str) or not text.strip():
                raise WorkspaceError(f"a schedule needs a {key}")
            if len(text.strip()) > limit:
                raise WorkspaceError(f"a schedule's {key} can have {limit} characters")
            wanted[key] = text.strip()
        if not isinstance(wanted["paused"], bool):
            raise WorkspaceError("paused must be true or false")
        return {**wanted, "days": clean_days(wanted["days"]), "time": clean_time(wanted.get("time"))}

    def save(self, schedule: dict[str, Any]) -> None:
        """Store a prepared schedule. It counts from now when its timing changes, so nothing is made up for."""
        try:
            previous = self.store.get_everything_schedule(schedule["schedule_id"])
        except KeyError:
            previous = None
        same = previous is not None and all(previous[key] == schedule[key] for key in ("days", "time", "paused"))
        self.store.put_everything_schedule({
            **schedule, "counts_from": previous["counts_from"] if same else self.now().isoformat()})

    def update(self, schedule_id: str, **changes: Any) -> None:
        with self.store.transaction():
            self.save(self.prepare(changes, schedule_id))

    # -- The timer ---------------------------------------------------------

    async def watch(self) -> None:
        while not self.everything.orch._closing:
            await asyncio.sleep(TICK_SECONDS)
            try:
                await self.start_due()
            except Exception:
                log.exception("Everything could not start its scheduled work")

    async def start_due(self) -> int:
        """Hand over what is due. Everything that is due at once shares one turn."""
        channel = self.everything.channel()
        if channel is None or self.everything.orch._closing or not self._due():
            return 0
        return await self.everything.orch._call(channel.channel_id, lambda: self._start(channel.channel_id))

    def _due(self) -> list[tuple[dict[str, Any], datetime]]:
        now = self.now()
        return [(schedule, due) for schedule in self.store.everything_schedules()
                if (due := self.due_at(schedule)) is not None and due <= now]

    def _start(self, channel_id: str) -> int:
        orch = self.everything.orch
        agent_id = self.everything._agent_id(self.store.get_channel(channel_id))
        # Read again inside the mailbox: it may have been paused, changed or started meanwhile.
        due = self._due() if agent_id else []
        if not due:
            return 0
        now = self.now()
        events = []
        # The entry and the new count are one step, so a crash neither loses a turn nor repeats it.
        with self.store.transaction():
            for schedule, at in due:
                late = f", and it is late: it was due {local_time(at.isoformat())}" if now - at > LATE else ""
                event = orch._append(channel_id, "everything_inbox", "everything", "everything", {
                    "type": "scheduled", "schedule_id": schedule["schedule_id"], "title": schedule["title"],
                    "due_at": at.isoformat(),
                    "text": f"The repeating work \"{schedule['title']}\" ({describe(schedule)}) is due{late}. "
                            f"What the user asked for: {schedule['prompt']}"})
                self.store.enqueue(channel_id, event.seq, agent_id)
                self.store.started_everything_schedule(schedule["schedule_id"], now.isoformat())
                events.append(event)
        for event in events:
            orch._publish(event)
        orch._pump(channel_id)
        return len(events)
