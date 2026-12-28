"""When Everything looks at its own work without being asked.

A timer reads the log every ``TICK_SECONDS``. It wakes the agent, which costs a
model call, only when a look could tell it something: a check-up it scheduled is
due, a task's thread has new messages, or a task went silent. All of that shares
one turn, and turns are at least the person's chosen interval apart. The agent
then decides whether the person hears about it.
"""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING, Any

from .models import TERMINAL_STATUSES, WorkspaceError

if TYPE_CHECKING:
    from .everything import Everything

log = logging.getLogger(__name__)

CHECKED_AT_KEY = "everything_checked_at"
TICK_SECONDS = 30
DEFAULT_MINUTES = 30
MIN_MINUTES, MAX_MINUTES = 5, 24 * 60
#: The wait between looks at one task doubles after each look, this many times.
MAX_DOUBLINGS = 3
#: How far ahead the agent may schedule a check-up, and how many it may have waiting.
MAX_AHEAD_MINUTES = 7 * 24 * 60
MAX_SCHEDULED = 20


def minutes_between(earlier: datetime, later: datetime) -> int:
    return max(0, int((later - earlier).total_seconds() // 60))


class CheckUps:
    def __init__(self, everything: Everything) -> None:
        self.everything = everything
        self.store = everything.store
        self.now = lambda: datetime.now(timezone.utc)
        # When each running turn last produced any output, kept or not.
        self._heard: dict[str, datetime] = {}

    # -- The person's choice -----------------------------------------------

    def settings(self) -> dict[str, Any]:
        saved = self.everything.saved_settings().get("check_ups") or {}
        return {"enabled": saved.get("enabled", True), "every_minutes": saved.get("every_minutes", DEFAULT_MINUTES)}

    @staticmethod
    def validate(enabled: bool, every_minutes: int) -> dict[str, Any]:
        if not MIN_MINUTES <= every_minutes <= MAX_MINUTES:
            raise WorkspaceError(f"check-ups can be {MIN_MINUTES} to {MAX_MINUTES} minutes apart")
        return {"enabled": enabled, "every_minutes": every_minutes}

    def state(self) -> dict[str, Any]:
        return {**self.settings(), "last_at": self.store.get_workspace_setting(CHECKED_AT_KEY)}

    # -- What the agent schedules ------------------------------------------

    def schedule(self, minutes: float, note: str, depth: int, task_id: str | None = None) -> None:
        due = self.now() + timedelta(minutes=min(max(minutes, 1), MAX_AHEAD_MINUTES))
        self.store.put_everything_check(note, due.isoformat(), depth, task_id)

    # -- Signs of life -----------------------------------------------------

    def heard(self, run_id: str) -> None:
        self._heard[run_id] = self.now()

    def run_ended(self, run_id: str) -> None:
        self._heard.pop(run_id, None)

    def last_sign(self, task: dict[str, Any]) -> datetime | None:
        """When a task's running turns last did anything; None while none has started."""
        signs = [self._heard.get(run.run_id) or datetime.fromisoformat(run.started_at)
                 for run in self.everything.task_runs(task)
                 if run.status not in TERMINAL_STATUSES and run.started_at]
        return max(signs, default=None)

    # -- The timer ---------------------------------------------------------

    async def watch(self) -> None:
        while not self.everything.orch._closing:
            await asyncio.sleep(TICK_SECONDS)
            try:
                await self.look_around()
            except Exception:
                log.exception("Everything could not check on its work")

    async def look_around(self) -> bool:
        """Wake the agent if something is worth a look now. Reading the log is free; only waking it isn't."""
        settings, channel = self.settings(), self.everything.channel()
        if channel is None or not settings["enabled"] or not self.everything.can_reply():
            return False
        now, gap = self.now(), timedelta(minutes=settings["every_minutes"])
        last = self.store.get_workspace_setting(CHECKED_AT_KEY)
        if last and now - datetime.fromisoformat(last) < gap:
            return False
        connected = self.store.everything_connections()
        scheduled = [check for check in self.store.everything_checks() if datetime.fromisoformat(check["due_at"]) <= now]
        looks: list[tuple[dict[str, Any], str]] = []
        for task in reversed(self.store.everything_tasks(open_only=True)):
            if task["status"] != "running" or task["channel_id"] not in connected:
                continue
            asked = next((check for check in scheduled if check["task_id"] == task["task_id"]), None)
            why = f"the look you scheduled ({asked['note']})" if asked else self._reason(task, now, gap)
            if why:
                looks.append((task, why))
        looked = {task["task_id"] for task, _ in looks}
        notes = [check for check in scheduled if check["task_id"] not in looked]
        if not looks and not notes:
            return False

        lines = [f"\"{task['title']}\" in {self.everything.channel_label(task['channel_id'])}: {why}" for task, why in looks]
        lines += [f"you wanted to look at this now: {check['note']}" for check in notes]
        payload = {"type": "check_up", "text": "; ".join(lines) + ".",
                   "looks": [{"task_id": task["task_id"], "after": task["looked_seq"]} for task, _ in looks]}
        with self.store.transaction():
            self.store.set_workspace_setting(CHECKED_AT_KEY, now.isoformat())
            for task, _ in looks:
                self.store.update_everything_task(
                    task["task_id"], looked_at=now.isoformat(), looks=task["looks"] + 1,
                    looked_seq=self.store.get_channel(task["channel_id"]).next_seq - 1)
            for check in scheduled:
                self.store.delete_everything_checks(check_id=check["check_id"])
        depth = max([task["depth"] for task, _ in looks] + [check["depth"] for check in notes])
        await self.everything.notify(payload, hop=depth + 1)
        self.everything.publish()
        return True

    def _reason(self, task: dict[str, Any], now: datetime, gap: timedelta) -> str | None:
        """Why a task deserves a look the agent did not schedule."""
        looked = datetime.fromisoformat(task["looked_at"] or task["updated_at"])
        said = self.everything.last_message(task)
        if said and said.seq > max(task["looked_seq"], task["message_seq"]) \
                and now - looked >= gap * 2 ** min(task["looks"], MAX_DOUBLINGS):
            return "its thread has new messages"
        # One look per silence: the next needs the work to go on and stop again.
        sign = self.last_sign(task)
        if sign is None:
            return "it is still waiting to start" if now - looked >= gap * 2 ** min(task["looks"], MAX_DOUBLINGS) else None
        if now >= sign + gap > looked:
            return f"no sign of activity for {minutes_between(sign, now)} minutes"
        return None
