"""Work that Everything repeats: what may be saved, when it starts, and what the person hears."""
import asyncio
import time
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from lgt.gateway import create_app
from lgt.schedules import DAYS, MAX_SCHEDULES, clean_days, clean_time, describe, next_due
from tests.support import eventually
from tests.test_everything import act, reopen, ws  # noqa: F401
from tests.test_everything_work import idle

MORNING = {"type": "schedule", "title": "Morning check", "prompt": "Say what needs me today.",
           "days": ["mon", "tue", "wed", "thu", "fri"], "time": "9:00"}


@pytest.fixture(autouse=True)
def kolkata(monkeypatch):
    if not hasattr(time, "tzset"):
        pytest.skip("this system has one fixed time zone")
    monkeypatch.setenv("TZ", "Asia/Kolkata")
    time.tzset()
    yield
    monkeypatch.undo()
    time.tzset()


def at(text):
    """A local time in January 2027; the 4th is a Monday."""
    return datetime.fromisoformat(f"2027-01-{text}").astimezone()


def clock(ws, text):
    ws.orch.everything.schedules.now = lambda: at(text).astimezone(timezone.utc)


def schedules(ws):
    return ws.orch.everything.state()["schedules"]


def inbox(ws, kind):
    return [e for e in ws.events(ws.home, "everything_inbox") if e.payload["type"] == kind]


async def saved(ws, action=MORNING, when="04 08:00"):
    """Everything saves a schedule because the person asked for it."""
    await ws.setup(ws.roblox)
    clock(ws, when)
    run = await ws.ask("Every weekday at 9, tell me what needs me")
    run.finish(act("Every weekday at 9.", action))
    await idle(ws, ws.home)
    return schedules(ws)[0]


@pytest.mark.parametrize(("days", "after", "due"), [
    (DAYS, "04 08:59", "04 09:00"),
    (DAYS, "04 09:00", "05 09:00"),
    (("mon",), "04 09:00", "11 09:00"),
    (("sat", "sun"), "04 12:00", "09 09:00"),
])
def test_the_next_turn_comes_after_the_last_by_local_time(days, after, due):
    assert next_due(list(days), "09:00", at(after)) == at(due)


def test_a_change_of_clocks_keeps_the_local_time(monkeypatch):
    monkeypatch.setenv("TZ", "Europe/Berlin")
    time.tzset()
    before = datetime(2027, 3, 27, 9).astimezone()
    due = next_due(list(DAYS), "09:00", before)
    assert due - before == timedelta(hours=23) and due.astimezone().hour == 9
    # 02:30 does not exist that night, and the work still happens once.
    night = next_due(list(DAYS), "02:30", datetime(2027, 3, 27, 12).astimezone())
    assert night.astimezone().day == 28 and next_due(list(DAYS), "02:30", night).astimezone().day == 29


def test_days_and_times_are_read_strictly():
    assert clean_days(None) == list(DAYS) and clean_days(["Friday", "mon"]) == ["mon", "fri"]
    assert clean_time(" 7:05 ") == "07:05"
    for value in ("25:00", "9", "9:60", "9 am", 9, None):
        with pytest.raises(ValueError):
            clean_time(value)
    for value in ("mon", ["someday"], [1]):
        with pytest.raises(ValueError):
            clean_days(value)
    assert describe({"days": list(DAYS), "time": "09:00"}) == "every day at 09:00"
    assert describe({"days": ["mon", "fri"], "time": "09:00"}) == "Mon, Fri at 09:00"


async def test_the_person_asks_and_everything_saves_it(ws):  # noqa: F811
    entry = await saved(ws)
    assert (entry["title"], entry["time"], entry["paused"], entry["last_at"]) == ("Morning check", "09:00", False, None)
    assert datetime.fromisoformat(entry["next_at"]) == at("04 09:00")
    reply = ws.events(ws.home, "message")[-1]
    assert reply.payload["everything"]["schedules"] == [{
        "change": "added", "schedule_id": entry["schedule_id"], "title": "Morning check",
        "days": ["mon", "tue", "wed", "thu", "fri"], "time": "09:00"}]
    # The next prompt names it, so the agent can answer questions about it and change it.
    run = await ws.ask("What do you do for me every day?", 2)
    assert entry["schedule_id"] in run.turn.prompt and "added the repeating work" in run.turn.prompt
    run.finish("I check in every weekday at 9.")


async def test_it_starts_once_each_time_and_the_person_hears_the_result(ws):  # noqa: F811
    await saved(ws)
    start = ws.orch.everything.schedules.start_due
    assert await start() == 0
    clock(ws, "04 09:00:10")
    assert await start() == 1 and await start() == 0
    run = await ws.next_run(ws.home, 2)
    assert "Say what needs me today." in run.turn.prompt and "it is late" not in inbox(ws, "scheduled")[0].payload["text"]
    await eventually(lambda: ws.orch.everything.state()["activity"] == {"phase": "thinking", "channel_name": None})
    run.finish("Two reviews wait for you.")
    await idle(ws, ws.home)
    assert ws.events(ws.home, "message")[-1].payload["text"] == "Two reviews wait for you."
    entry, = schedules(ws)
    assert datetime.fromisoformat(entry["next_at"]) == at("05 09:00") and datetime.fromisoformat(entry["last_at"]) == at("04 09:00:10")
    # Friday's turn is followed by Monday's.
    clock(ws, "08 09:00")
    assert await start() == 1
    (await ws.next_run(ws.home, 3)).finish("Nothing today.")
    await idle(ws, ws.home)
    clock(ws, "10 12:00")
    assert await start() == 0


async def test_it_can_hand_out_work_and_stay_quiet_when_asked_to(ws):  # noqa: F811
    await saved(ws)
    before = len(ws.events(ws.home, "message"))
    clock(ws, "04 09:00")
    await ws.orch.everything.schedules.start_due()
    (await ws.next_run(ws.home, 2)).finish(act("", {"type": "quiet"}))
    await idle(ws, ws.home)
    assert len(ws.events(ws.home, "message")) == before
    clock(ws, "05 09:00")
    await ws.orch.everything.schedules.start_due()
    (await ws.next_run(ws.home, 3)).finish(act("Running the tests.", {
        "type": "delegate", "channel": ws.roblox, "title": "Run the tests", "prompt": "Run them."}))
    worker = await ws.next_run(ws.roblox, 1)
    worker.finish("All green")
    (await ws.next_run(ws.home, 4)).finish("The tests pass.")
    await idle(ws, ws.home)
    assert ws.events(ws.home, "message")[-1].payload["text"] == "The tests pass."


async def test_time_missed_while_closed_is_made_up_once(ws, monkeypatch):  # noqa: F811
    entry = await saved(ws)
    await ws.orch.close()
    monkeypatch.setattr("lgt.schedules.TICK_SECONDS", 0.01)
    orch = reopen(ws)
    clock(ws, "07 14:00")
    # The timer itself finds it once Lgt is open again.
    await orch.start()
    (await ws.next_run(ws.home, 1)).finish("Here is Monday's check.")
    await idle(ws, ws.home)
    await asyncio.sleep(0.05)
    event, = inbox(ws, "scheduled")
    assert "it is late: it was due 04 Jan 09:00" in event.payload["text"]
    assert event.payload["schedule_id"] == entry["schedule_id"] and len(ws.runs(ws.home)) == 1
    assert datetime.fromisoformat(schedules(ws)[0]["next_at"]) == at("08 09:00")


async def test_work_due_together_shares_a_turn_and_waits_for_the_current_one(ws):  # noqa: F811
    await ws.setup(ws.roblox)
    clock(ws, "04 08:00")
    (await ws.ask("Two things every day")).finish(act("Both saved.", MORNING, {**MORNING, "title": "Weather", "prompt": "Weather."}))
    await idle(ws, ws.home)
    busy = await ws.ask("Something else", 2)
    clock(ws, "04 09:00")
    assert await ws.orch.everything.schedules.start_due() == 2
    assert len(ws.runs(ws.home)) == 2
    busy.finish("Done.")
    run = await ws.next_run(ws.home, 3)
    assert len(run.turn.delivery_seqs) == 2
    run.finish("Sunny, and nothing needs you.")
    await idle(ws, ws.home)
    assert len(ws.runs(ws.home)) == 3


async def test_changing_pausing_and_removing_by_chat(ws):  # noqa: F811
    entry = await saved(ws)
    schedule_id = entry["schedule_id"]

    async def tell(count, **action):
        run = await ws.ask("Change it", count)
        run.finish(act("Done.", {"schedule": schedule_id, **action}))
        await idle(ws, ws.home)
        return ws.events(ws.home, "message")[-1].payload["everything"]["schedules"][0]["change"]

    assert await tell(2, type="schedule", paused=True) == "paused"
    assert schedules(ws)[0]["next_at"] is None
    clock(ws, "06 10:00")
    assert await ws.orch.everything.schedules.start_due() == 0
    # What was missed during a pause is not made up.
    assert await tell(3, type="schedule", paused=False) == "resumed"
    assert await ws.orch.everything.schedules.start_due() == 0
    assert datetime.fromisoformat(schedules(ws)[0]["next_at"]) == at("07 09:00")
    assert await tell(4, type="schedule", time="18:30", days=["fri"]) == "changed"
    changed, = schedules(ws)
    assert (changed["prompt"], changed["days"], changed["time"]) == (entry["prompt"], ["fri"], "18:30")
    assert await tell(5, type="unschedule") == "removed"
    assert schedules(ws) == []


async def test_a_new_wording_does_not_skip_a_turn_that_is_due(ws):  # noqa: F811
    entry = await saved(ws)
    clock(ws, "04 09:00:05")
    ws.orch.everything.schedules.update(entry["schedule_id"], prompt="Only the urgent things.")
    assert await ws.orch.everything.schedules.start_due() == 1
    (await ws.next_run(ws.home, 2)).finish("Nothing urgent.")


@pytest.mark.parametrize(("action", "reason"), [
    ({**MORNING, "time": "soon"}, "24-hour local time"),
    ({**MORNING, "days": ["someday"]}, "days must be among"),
    ({**MORNING, "prompt": " "}, "needs a prompt"),
    ({"type": "schedule", "schedule": "gone", "paused": True}, "no schedule 'gone'"),
    ({"type": "unschedule"}, "needs schedule"),
])
async def test_a_wrong_schedule_is_rejected_with_the_reason(ws, action, reason):  # noqa: F811
    await ws.setup(ws.roblox)
    (await ws.ask("Every morning")).finish(act("Saved.", action))
    retry = await ws.next_run(ws.home, 2)
    assert reason in inbox(ws, "action_error")[0].payload["text"] and schedules(ws) == []
    retry.finish(act("Every weekday at 9.", MORNING))
    await idle(ws, ws.home)
    assert len(schedules(ws)) == 1


async def test_only_the_person_can_ask_for_repeating_work(ws):  # noqa: F811
    """An agent's report, or the repeating work itself, can't make Everything run again and again."""
    await saved(ws)
    clock(ws, "04 09:00")
    await ws.orch.everything.schedules.start_due()
    (await ws.next_run(ws.home, 2)).finish(act("Adding another.", {**MORNING, "title": "Second"}))
    await eventually(lambda: inbox(ws, "action_error"))
    assert "only the user can ask" in inbox(ws, "action_error")[0].payload["text"]
    (await ws.next_run(ws.home, 3)).finish("Nothing needs you.")
    await idle(ws, ws.home)
    assert len(schedules(ws)) == 1


async def test_there_is_a_limit(ws):  # noqa: F811
    await ws.setup(ws.roblox)
    (await ws.ask("Lots")).finish(act("Saved.", *[{**MORNING, "title": f"Work {n}"} for n in range(MAX_SCHEDULES + 1)]))
    await eventually(lambda: inbox(ws, "action_error"))
    assert len(schedules(ws)) == MAX_SCHEDULES


async def test_it_waits_while_nobody_runs_everything(ws):  # noqa: F811
    await saved(ws)
    await ws.orch.retire_agent("lead")
    clock(ws, "04 09:00")
    assert await ws.orch.everything.schedules.start_due() == 0
    await ws.orch.everything.update("tester")
    assert await ws.orch.everything.schedules.start_due() == 1


async def test_pausing_and_deleting_over_http(ws):  # noqa: F811
    entry = await saved(ws)
    path = f"/everything/schedules/{entry['schedule_id']}"
    transport = httpx.ASGITransport(app=create_app(ws.orch, manage_lifespan=False), client=("127.0.0.1", 1))
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8000") as client:
        body = (await client.patch(path, json={"paused": True})).json()
        assert body["schedules"][0]["paused"] is True and body["schedules"][0]["next_at"] is None
        assert (await client.patch(path, json={"paused": False})).json()["schedules"][0]["next_at"] == entry["next_at"]
        assert (await client.patch(path, json={"paused": "no"})).status_code == 422
        assert (await client.delete(path)).json()["schedules"] == []
        assert (await client.delete(path)).status_code == 404
        assert (await client.patch(path, json={"paused": True})).status_code == 404
