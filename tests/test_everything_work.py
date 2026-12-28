"""Everything looking into threads, checking on its work, and choosing how it runs."""
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from lgt.gateway import create_app
from lgt.models import WorkspaceError
from lgt.store import Store
from tests.support import eventually
from tests.test_everything import act, delegate, running, task, ws  # noqa: F401  (ws is a fixture)

QUIET = {"type": "quiet"}


class Clock:
    """Moves Everything's sense of time without waiting."""

    def __init__(self, ws):
        self.ahead = timedelta()
        ws.orch.everything.check_ups.now = lambda: datetime.now(timezone.utc) + self.ahead

    def skip(self, minutes):
        self.ahead += timedelta(minutes=minutes)


async def idle(ws, channel_id):
    await eventually(lambda: not ws.store.list_runs(channel_id, active_only=True))


def said(ws):
    return [event.payload["text"] for event in ws.events(ws.home, "message") if event.author_kind == "agent"]


async def handed_over(ws, text="On it.", *extra, **options):
    """Everything has given #roblox one task, and its agent is working."""
    await ws.setup(ws.roblox)
    (await ws.ask("Fix the jump bug")).finish(act(text, delegate(ws, "Fix jump", "Players double jump.", **options), *extra))
    worker = await running(ws, ws.roblox)
    await idle(ws, ws.home)
    return worker


# Reading -----------------------------------------------------------------


async def test_open_work_shows_its_thread_in_every_prompt(ws):
    worker = await handed_over(ws, focus=True)
    worker.emit("message", text="Found it in jump.lua", phase="commentary")
    worker.emit("tool_call", tool="Bash", summary="run the tests")
    await eventually(lambda: ws.events(ws.roblox, "tool_call"))
    prompt = (await ws.ask("How's it going?", 2)).turn.prompt
    assert "Found it in jump.lua" in prompt and "Bash: run the tests" in prompt
    assert '"minutes_since_activity": 0' in prompt


async def test_reading_a_thread_is_invisible_and_ends_in_one_answer(ws):
    worker = await handed_over(ws, focus=True)
    worker.emit("message", text="Step one. " + "x" * 2000, phase="commentary")
    await eventually(lambda: len(ws.events(ws.roblox, "message")) == 2)
    read = {"type": "read", "task": task(ws, "Fix jump")["task_id"]}
    (await ws.ask("Details please", 2)).finish(act("", read))
    answer = await ws.next_run(ws.home, 3)
    assert "x" * 2000 in answer.turn.prompt and "coder is running now" in answer.turn.prompt
    assert said(ws) == ["On it."]
    # The log says what was read, but never holds the other channel's text.
    entry = ws.events(ws.home, "everything_inbox")[-1]
    assert entry.payload["type"] == "read" and "Step one" not in str(entry.payload)
    # The question is still open, so the agent cannot end it in silence.
    answer.finish(act("", QUIET))
    retry = await ws.next_run(ws.home, 4)
    assert "the user is waiting for your answer" in retry.turn.prompt
    await eventually(lambda: (ws.orch.everything.state()["activity"] or {}).get("phase") == "retrying")
    retry.finish("Step one is done.")
    await eventually(lambda: said(ws) == ["On it.", "Step one is done."])
    assert "x" * 2000 not in (await ws.ask("Thanks", 5)).turn.prompt


async def test_reading_a_channel_names_its_threads_and_respects_edits(ws):
    await ws.setup(ws.roblox)
    first = await ws.orch.send_message(ws.roblox, "Build the lobby")
    (await ws.next_run(ws.roblox, 1)).finish("Lobby built")
    await idle(ws, ws.roblox)
    second = await ws.orch.send_message(ws.roblox, "The password is hunter2")
    (await ws.next_run(ws.roblox, 2)).finish("Noted")
    await idle(ws, ws.roblox)
    await ws.orch.edit_message(ws.roblox, second.seq, deleted=True)

    (await ws.ask("What's new in roblox?")).finish(act("", {"type": "read", "channel": ws.roblox}))
    prompt = (await ws.next_run(ws.home, 2)).turn.prompt
    assert f"thread #{first.seq}] coder: Lobby built" in prompt and "hunter2" not in prompt
    ws.runs(ws.home)[1].finish(act("", {"type": "read", "channel": "roblox", "thread": f"#{first.seq}"}))
    prompt = (await ws.next_run(ws.home, 3)).turn.prompt
    read = prompt[prompt.rindex("<read "):]
    assert "Build the lobby" in read and "Lobby built" in read and "Noted" not in read


@pytest.mark.parametrize("action, reason", [
    ({"type": "read", "channel": "docs"}, "not a connected channel"),
    ({"type": "read", "channel": "roblox", "thread": 99}, "no message #99"),
    ({"type": "read", "task": "nope"}, "no task"),
])
async def test_it_reads_only_what_it_is_connected_to(ws, action, reason):
    await ws.setup(ws.roblox)
    (await ws.ask("Look")).finish(act("", action))
    assert reason in (await ws.next_run(ws.home, 2)).turn.prompt


async def test_disconnecting_a_channel_ends_access_to_its_tasks(ws):
    worker = await handed_over(ws, focus=True)
    worker.emit("message", text="Secret progress", phase="commentary")
    await eventually(lambda: len(ws.events(ws.roblox, "message")) == 2)
    ws.orch.everything.disconnect(ws.roblox)
    chief = await ws.ask("Status?", 2)
    assert "Secret progress" not in chief.turn.prompt
    chief.finish(act("", {"type": "read", "task": task(ws, "Fix jump")["task_id"]}))
    assert "no longer connected" in (await ws.next_run(ws.home, 3)).turn.prompt


# Checking on work ---------------------------------------------------------


async def test_it_looks_only_when_a_thread_has_news_and_waits_longer_each_time(ws):
    clock, checks = Clock(ws), ws.orch.everything.check_ups
    worker = await handed_over(ws, focus=True)
    assert not await checks.look_around()
    worker.emit("message", text="Tests pass now", phase="commentary")
    await eventually(lambda: len(ws.events(ws.roblox, "message")) == 2)
    clock.skip(29)
    assert not await checks.look_around()
    clock.skip(1)
    assert await checks.look_around()
    look = await running(ws, ws.home, 2)
    assert "Tests pass now" in look.turn.prompt and "new messages" in look.turn.prompt
    state = ws.orch.everything.state()
    assert state["activity"] is None and state["check_ups"]["running"] is True
    look.finish(act("Still fine.", QUIET))
    await idle(ws, ws.home)
    assert said(ws) == ["On it."]
    assert "Still fine." in ws.events(ws.home, "everything_inbox")[-1].payload["text"]

    # Nothing new was said, and the work is alive: no model call, however long it takes.
    for _ in range(4):
        clock.skip(20)
        worker.emit("tool_call", tool="Bash", summary="tests")
        await eventually(lambda: checks.last_sign(task(ws, "Fix jump")) >= checks.now() - timedelta(minutes=1))
        assert not await checks.look_around()
    worker.emit("message", text="Second milestone", phase="commentary")
    await eventually(lambda: len(ws.events(ws.roblox, "message")) == 3)
    assert await checks.look_around()
    prompt = (await ws.next_run(ws.home, 3)).turn.prompt
    fresh = prompt[prompt.rindex("<read "):]
    assert "Second milestone" in fresh and "Tests pass now" not in fresh


async def test_silence_gets_one_look_and_a_quiet_follow_up(ws):
    clock, checks = Clock(ws), ws.orch.everything.check_ups
    await handed_over(ws)
    clock.skip(45)
    assert await checks.look_around()
    look = await ws.next_run(ws.home, 2)
    assert "no sign of activity for 45 minutes" in look.turn.prompt
    look.finish(act("", QUIET, {"type": "follow_up", "task": task(ws, "Fix jump")["task_id"], "prompt": "Stuck?"}))
    await eventually(lambda: "Stuck?" in [e.payload["text"] for e in ws.events(ws.roblox, "message")])
    assert said(ws) == ["On it."] and task(ws, "Fix jump")["looks"] == 0

    # Looking again at the same silence would tell it nothing new.
    await running(ws, ws.roblox, 2)
    await idle(ws, ws.home)
    clock.skip(31)
    assert await checks.look_around()
    (await ws.next_run(ws.home, 3)).finish(act("", QUIET))
    await idle(ws, ws.home)
    clock.skip(500)
    assert not await checks.look_around()


async def test_it_schedules_its_own_looks(ws):
    clock, checks = Clock(ws), ws.orch.everything.check_ups
    worker = await handed_over(ws, "On it.", {"type": "check_later", "minutes": 90, "note": "the release build"},
                               check_after=10)
    clock.skip(10)
    assert await checks.look_around()
    look = await ws.next_run(ws.home, 2)
    assert "the look you scheduled" in look.turn.prompt
    look.finish("It's halfway there.")
    await eventually(lambda: said(ws)[-1] == "It's halfway there.")
    # Finished work reports by itself, but the other look has no task to report for it.
    worker.finish("@chief Fixed.")
    (await ws.next_run(ws.home, 3)).finish("The jump bug is fixed.")
    await idle(ws, ws.home)
    clock.skip(80)
    assert await checks.look_around()
    assert "you wanted to look at this now: the release build" in (await ws.next_run(ws.home, 4)).turn.prompt
    assert ws.store.everything_checks() == []


async def test_looks_never_come_closer_than_the_chosen_interval(ws):
    clock, checks = Clock(ws), ws.orch.everything.check_ups
    await handed_over(ws, "Ok", {"type": "check_later", "minutes": 1, "note": "a"},
                      {"type": "check_later", "minutes": 5, "note": "b"})
    clock.skip(2)
    assert await checks.look_around()
    (await ws.next_run(ws.home, 2)).finish(act("", QUIET))
    await idle(ws, ws.home)
    clock.skip(10)
    assert not await checks.look_around()
    clock.skip(20)
    assert await checks.look_around()


async def test_check_ups_can_be_turned_off(ws):
    clock, checks = Clock(ws), ws.orch.everything.check_ups
    await handed_over(ws, check_after=10)
    state = await ws.orch.everything.update(check_ups={"enabled": False, "every_minutes": 60})
    assert (state["check_ups"]["enabled"], state["check_ups"]["every_minutes"], ws.store.everything_checks()) == (False, 60, [])
    clock.skip(600)
    assert not await checks.look_around()
    chief = await ws.ask("Look at it again tonight", 2)
    assert "check_later" not in chief.turn.prompt and "check_after" not in chief.turn.prompt
    chief.finish(act("Will do.", {"type": "check_later", "minutes": 60, "note": "x"}))
    assert "turned check-ups off" in (await ws.next_run(ws.home, 3)).turn.prompt


async def test_a_result_is_never_swallowed(ws):
    worker = await handed_over(ws)
    worker.finish("@chief Fixed.")
    (await ws.next_run(ws.home, 2)).finish(act("The jump bug is fixed.", QUIET))
    await eventually(lambda: said(ws)[-1] == "The jump bug is fixed.")


async def test_a_message_during_a_check_up_is_answered(ws):
    clock, checks = Clock(ws), ws.orch.everything.check_ups
    await handed_over(ws)
    clock.skip(45)
    assert await checks.look_around()
    look = await running(ws, ws.home, 2)
    await ws.orch.send_message(ws.home, "All good?")
    look.finish(act("", QUIET))
    chief = await running(ws, ws.home, 3)
    await eventually(lambda: (ws.orch.everything.state()["activity"] or {}).get("phase") == "thinking")
    chief.finish(act("All good.", QUIET))
    await eventually(lambda: said(ws)[-1] == "All good.")


# Focus mode ---------------------------------------------------------------


@pytest.mark.parametrize("channel_focus, focus", [(False, True), (True, False)])
async def test_focus_is_chosen_for_one_thread_only(ws, channel_focus, focus):
    await ws.orch.patch_channel(ws.roblox, focus_mode=channel_focus)
    worker = await handed_over(ws, focus=focus)
    assert worker.turn.channel.focus_mode is focus
    assert ("<response_mode>" in worker.turn.prompt) is not focus
    worker.emit("message", text="Working", phase="commentary")
    worker.finish("@chief Fixed.")
    await idle(ws, ws.roblox)
    progress = [event.payload["text"] for event in ws.events(ws.roblox, "message") if event.author_kind == "agent"]
    assert progress == (["Working", "@chief Fixed."] if focus else ["@chief Fixed."])
    briefing = next(e for e in ws.events(ws.roblox, "message") if e.author_kind == "everything")
    assert briefing.payload["everything_task"]["focus_mode"] is focus
    # Everyone else keeps the channel's setting, and so does work without a choice.
    assert ws.store.get_channel(ws.roblox).focus_mode is channel_focus
    await ws.orch.send_message(ws.roblox, "And mine")
    assert (await ws.next_run(ws.roblox, 2)).turn.channel.focus_mode is channel_focus


async def test_a_follow_up_can_change_focus_and_agents_in_the_thread_share_it(ws):
    worker = await handed_over(ws)
    assert worker.turn.channel.focus_mode is False
    worker.finish("@chief Fixed.")
    (await ws.next_run(ws.home, 2)).finish(act("Asking for a test.", {
        "type": "follow_up", "task": task(ws, "Fix jump")["task_id"], "prompt": "Test it", "focus": True}))
    again = await ws.next_run(ws.roblox, 2)
    assert again.turn.channel.focus_mode is True
    again.finish("@tester please run it")
    helper = await ws.next_run(ws.roblox, 3)
    assert (helper.turn.agent.agent_id, helper.turn.channel.focus_mode) == ("tester", True)


async def test_shared_turns_keep_the_fuller_history(ws):
    await ws.setup(ws.roblox)
    (await ws.ask("Two things")).finish(act("Ok", delegate(ws, "A", "a", focus=False), delegate(ws, "B", "b", focus=True)))
    worker = await ws.next_run(ws.roblox, 1)
    assert len(worker.turn.delivery_seqs) == 2 and worker.turn.channel.focus_mode is True


# CLI and model ------------------------------------------------------------


async def test_everything_can_run_on_its_own_cli_and_model(ws):
    await ws.setup(ws.roblox)
    assert ws.orch.everything.state()["runtime"] is None
    chosen = {"harness": "codex", "model": "deep", "reasoning_effort": None}
    assert (await ws.orch.everything.update(runtime=chosen))["runtime"] == chosen
    chief = await ws.ask("hi")
    assert (chief.turn.agent.agent_id, chief.turn.agent.model) == ("lead", "deep")
    chief.finish("Hey")
    await idle(ws, ws.home)
    # Only here: the agent itself and its other conversations keep their model.
    assert ws.store.get_agent("lead").model == ""
    with pytest.raises(WorkspaceError, match="not offered"):
        await ws.orch.everything.update(runtime={**chosen, "model": "nope"}, alias="boss")
    assert (ws.orch.everything.state()["runtime"], ws.orch.everything.alias()) == (chosen, "chief")
    assert (await ws.orch.everything.update(runtime=None))["runtime"] is None
    assert (await ws.ask("hi again", 2)).turn.agent.model == ""


async def test_settings_over_http(ws):
    app = create_app(ws.orch)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1") as client:
            await client.post("/everything", json={"agent_id": "lead"})
            body = {"runtime": {"harness": "codex", "model": "deep"}, "check_ups": {"enabled": True, "every_minutes": 60}}
            state = (await client.patch("/everything", json=body)).json()
            assert state["runtime"] == {"harness": "codex", "model": "deep", "reasoning_effort": None}
            assert state["check_ups"] == {"enabled": True, "every_minutes": 60, "last_at": None, "running": False}
            assert (await client.patch("/everything", json={"alias": "boss"})).json()["runtime"]["model"] == "deep"
            assert (await client.patch("/everything", json={"runtime": None})).json()["runtime"] is None
            for bad in ({"check_ups": {"enabled": True, "every_minutes": 1}}, {"runtime": {"harness": "custom", "model": "x"}}):
                assert (await client.patch("/everything", json=bad)).status_code == 422


def test_older_task_tables_gain_the_new_columns(tmp_path):
    store = Store(tmp_path / "db.sqlite")
    for column in ("focus_mode", "looked_at", "looked_seq", "looks"):
        store.conn.execute(f"ALTER TABLE everything_tasks DROP COLUMN {column}")
    store.conn.execute("DROP TABLE everything_checks")
    store.close()
    store = Store(tmp_path / "db.sqlite")
    columns = {row["name"] for row in store.conn.execute("PRAGMA table_info(everything_tasks)")}
    assert {"focus_mode", "looked_at", "looked_seq", "looks"} <= columns and store.everything_checks() == []
    store.close()


# Needing the person -------------------------------------------------------


async def test_a_handed_over_question_reaches_the_person_through_everything_only(ws):
    def questions():
        return [(item["state"], item["question"]["channel_id"], item["question"]["text"])
                for item in ws.orch.agent_statuses() if item["question"]]

    worker = await handed_over(ws)
    worker.finish("Two ways to fix it. Should I cap the jump or add a cooldown?")
    chief = await running(ws, ws.home, 2)
    # Everything hears the question first and may be able to answer it.
    assert questions() == []
    chief.finish(act("", {"type": "ask", "question": "Cap the jump, or add a cooldown?", "options": ["Cap", "Cooldown"]}))
    await idle(ws, ws.home)
    assert questions() == [("needs_you", ws.home, "Cap the jump, or add a cooldown?")]
    await ws.orch.mark_read(ws.home, ws.store.get_channel(ws.home).next_seq - 1)
    assert questions() == []
