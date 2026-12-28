import asyncio
import json

import httpx
import pytest

from lgt.everything import split_actions
from lgt.gateway import create_app
from lgt.models import Agent, WorkspaceError
from lgt.orchestrator import Orchestrator
from lgt.store import Store
from lgt.streaming_adapter import ClaudeRunner
from tests.support import ControlledFactory, eventually, settings
from tests.test_steering import SteerableFactory


class Registry:
    """One installed CLI, with permissive validation."""

    def list(self):
        return [{"harness": "codex", "found": True, "capabilities": {"resume": True}, "tools": [],
                 "models": [{"id": "fast", "default": True}, {"id": "deep", "default": False}]}]

    def validate_agent(self, agent):
        if agent.model not in {"", "fast", "deep"}:
            raise WorkspaceError(f"model {agent.model} is not offered")


class Summarizer:
    def __init__(self):
        self.prompts = []
        self.error = None

    async def summarize(self, prompt, max_chars, *, harness="claude", model=None):
        self.prompts.append(prompt)
        if self.error:
            raise RuntimeError(self.error)
        return f"summary {len(self.prompts)}"


class Workspace:
    def __init__(self, tmp_path, **overrides):
        self.store = Store(tmp_path / "db.sqlite")
        self.factory = ControlledFactory()
        self.summarizer = Summarizer()
        self.orch = Orchestrator(self.store, settings(tmp_path, **overrides), self.factory, lambda *_: True,
                                 human_id="local", summarizer=self.summarizer, harness_registry=Registry())
        for name in ("lead", "coder", "tester"):
            self.orch.put_agent(Agent(name, name, name, f"{name} agent", "codex", "", "Help."))
        self.roblox = self.orch.create_channel("roblox", agent_ids=["coder", "tester"],
                                               primary_agent_id="coder").channel_id
        self.docs = self.orch.create_channel("docs", agent_ids=["tester"], primary_agent_id="tester").channel_id

    async def setup(self, *channels, agent_id="lead", alias="chief"):
        state = await self.orch.everything.setup(agent_id, list(channels), alias)
        self.home = state["channel_id"]
        return state

    def runs(self, channel_id):
        return [r for r in self.factory.started if r.turn.channel.channel_id == channel_id]

    async def next_run(self, channel_id, count):
        await eventually(lambda: len(self.runs(channel_id)) >= count)
        return self.runs(channel_id)[count - 1]

    def events(self, channel_id, kind):
        return [e for e in self.store.events(channel_id) if e.kind == kind]

    async def ask(self, text, count=1):
        await self.orch.send_message(self.home, text)
        return await self.next_run(self.home, count)


def act(text, *actions):
    return f"{text}\n```lgt-everything\n{json.dumps({'actions': list(actions)})}\n```"


@pytest.fixture
async def ws(tmp_path):
    workspace = Workspace(tmp_path)
    yield workspace
    await workspace.orch.close()
    workspace.store.close()


def test_split_actions_removes_the_block_and_reports_bad_json():
    prose, actions, errors = split_actions(act("On it", {"type": "ask"}))
    assert (prose, actions, errors) == ("On it", [{"type": "ask"}], [])
    prose, actions, errors = split_actions("Hi\n```lgt-everything\n{oops\n```")
    assert prose == "Hi" and actions == [] and "not valid JSON" in errors[0]


async def test_setup_summarizes_only_chosen_channels_without_running_their_agents(ws):
    await ws.orch.send_message(ws.roblox, "Build the lobby")
    run = await ws.next_run(ws.roblox, 1)
    run.finish("Lobby built")
    await eventually(lambda: not ws.store.list_runs(ws.roblox, active_only=True))

    await ws.setup(ws.roblox)
    await eventually(lambda: ws.orch.everything.state()["channels"][0]["summary_status"] == "ready")

    entry, = ws.orch.everything.state()["channels"]
    assert (entry["channel_id"], entry["summary"]) == (ws.roblox, "summary 1")
    assert "Lobby built" in ws.summarizer.prompts[0]
    assert len(ws.factory.started) == 1
    # Nothing new was said, so refreshing calls no model.
    await ws.orch.everything.request_summary(ws.roblox)
    assert len(ws.summarizer.prompts) == 1


async def test_summary_failure_is_visible_and_can_be_retried(ws):
    await ws.orch.send_message(ws.docs, "Write the guide")
    ws.summarizer.error = "no plan left"
    await ws.setup(ws.docs)
    await eventually(lambda: ws.orch.everything.state()["channels"][0]["summary_status"] == "failed")
    assert "no plan left" in ws.orch.everything.state()["channels"][0]["summary_error"]
    ws.summarizer.error = None
    await ws.orch.everything.request_summary(ws.docs)
    assert ws.orch.everything.state()["channels"][0]["summary_status"] == "ready"


async def test_delegates_without_waiting_and_hears_back(ws):
    await ws.setup(ws.roblox)
    chief = await ws.ask("Fix the jump bug")
    assert chief.turn.chat_only and '"name": "roblox"' in chief.turn.prompt and '"name": "docs"' not in chief.turn.prompt
    chief.finish(act("Passed it to roblox.", {"type": "delegate", "channel": ws.roblox, "title": "Fix jump bug",
                                               "prompt": "Players can double jump."}))

    worker = await ws.next_run(ws.roblox, 1)
    reply = ws.events(ws.home, "message")[-1]
    assert reply.payload["text"] == "Passed it to roblox." and reply.payload["author_handle"] == "chief"
    task_id = reply.payload["everything"]["tasks"][0]["task_id"]
    delegated = ws.events(ws.roblox, "message")[-1]
    assert (delegated.author_kind, delegated.payload["text"]) == ("everything", "Players can double jump.")
    assert worker.turn.agent.agent_id == "coder" and "@chief" in worker.turn.prompt
    await eventually(lambda: [t["agents"] and t["agents"][0]["agent_id"]
                              for t in ws.orch.everything.state()["tasks"]] == ["coder"])

    # The user keeps talking while the task runs.
    second = await ws.ask("How's it going?", 2)
    assert "Fix jump bug" in second.turn.prompt
    second.finish("Still on it.")

    worker.finish("@chief Fixed in jump.lua, tests pass.")
    third = await ws.next_run(ws.home, 3)
    assert "Fixed in jump.lua" in third.turn.prompt
    await eventually(lambda: ws.store.get_everything_task(task_id)["status"] == "finished")
    third.finish("Jump bug is fixed.")
    await eventually(lambda: ws.events(ws.home, "message")[-1].payload["text"] == "Jump bug is fixed.")
    # The report woke Everything once; finishing the task did not wake it again.
    assert len(ws.events(ws.home, "everything_inbox")) == 1
    assert [e.payload["status"] for e in ws.events(ws.home, "everything_task")] == ["pending", "running", "finished"]


async def test_runs_record_which_messages_they_picked_up(ws):
    await ws.setup()
    first = await ws.ask("hey")
    await ws.orch.send_message(ws.home, "also this")
    await ws.orch.send_message(ws.home, "and this")
    seqs = [e.seq for e in ws.events(ws.home, "message")]
    picked = lambda: [e.payload["delivery_seqs"] for e in ws.events(ws.home, "run_status") if e.payload["status"] == "queued"]
    assert picked() == [seqs[:1]]
    first.finish("Hi!")
    (await ws.next_run(ws.home, 2)).finish("Got both.")
    assert picked() == [seqs[:1], seqs[1:]]


async def test_state_says_what_everything_is_doing(ws):
    await ws.setup(ws.roblox)
    activity = lambda: ws.orch.everything.state()["activity"]
    assert activity() is None
    chief = await ws.ask("Fix the jump bug")
    await eventually(lambda: activity() == {"phase": "thinking", "channel_name": None})
    chief.emit("text_delta", text="Passing it on.\n``")
    await eventually(lambda: activity()["phase"] == "writing")
    chief.emit("text_delta", text='`lgt-everything\n{"actions": [{"type": "dele')
    chief.emit("text_delta", text='gate", "prompt": "x"')
    await eventually(lambda: activity()["phase"] == "delegating")
    chief.finish(act("Passing it on.", {"type": "delegate", "channel": ws.roblox, "title": "Fix jump", "prompt": "Fix it."}))
    await eventually(lambda: activity() is None)
    (await ws.next_run(ws.roblox, 1)).finish("@chief Fixed.")
    second = await ws.next_run(ws.home, 2)
    await eventually(lambda: activity() == {"phase": "reading", "channel_name": "#roblox"})
    assert ws.orch.everything._published["activity"] == activity()
    second.finish("Done.")
    await eventually(lambda: ws.orch.everything._published["activity"] is None and not ws.orch.everything._streams)


async def test_work_that_ends_without_a_report_is_still_reported(ws):
    await ws.setup(ws.roblox)
    (await ws.ask("Fix it")).finish(act("Ok", {"type": "delegate", "channel": "roblox", "title": "Fix",
                                                "prompt": "Fix it", "agent": "@tester"}))
    worker = await ws.next_run(ws.roblox, 1)
    assert worker.turn.agent.agent_id == "tester"
    worker.finish("All green now.")
    await ws.next_run(ws.home, 2)
    inbox, = ws.events(ws.home, "everything_inbox")
    assert inbox.payload["type"] == "task_finished" and inbox.payload["text"] == "All green now."


async def test_task_stays_open_while_an_agent_delegates_inside_the_channel(ws):
    await ws.setup(ws.roblox)
    (await ws.ask("Ship it")).finish(act("Ok", {"type": "delegate", "channel": ws.roblox, "title": "Ship",
                                                 "prompt": "Ship it"}))
    (await ws.next_run(ws.roblox, 1)).finish("<@tester:delegation> please verify")
    helper = await ws.next_run(ws.roblox, 2)
    assert [t["agents"][0]["agent_id"] for t in ws.orch.everything.state()["tasks"]] == ["tester"]
    assert not ws.events(ws.home, "everything_inbox")
    helper.finish("Verified.")
    await eventually(lambda: ws.events(ws.home, "everything_inbox"))


async def test_failed_run_and_follow_up_on_the_same_task(ws):
    await ws.setup(ws.roblox)
    (await ws.ask("Go")).finish(act("Ok", {"type": "delegate", "channel": ws.roblox, "title": "Go", "prompt": "Go"}))
    (await ws.next_run(ws.roblox, 1)).finish(None, ok=False)
    chief = await ws.next_run(ws.home, 2)
    task, = ws.store.everything_tasks()
    assert task["status"] == "failed" and ws.events(ws.home, "everything_inbox")[0].payload["type"] == "task_failed"
    chief.finish(act("Trying again.", {"type": "follow_up", "task": task["task_id"], "prompt": "Try again"}))
    again = await ws.next_run(ws.roblox, 2)
    assert again.turn.run.trigger_seq == ws.events(ws.roblox, "message")[-1].seq
    assert ws.store.get_everything_task(task["task_id"])["chain_id"] == task["chain_id"]
    again.finish("Done")
    await eventually(lambda: ws.store.get_everything_task(task["task_id"])["status"] == "finished")


async def test_cancelled_task_is_recorded_without_waking_everything(ws):
    await ws.setup(ws.roblox)
    (await ws.ask("Go")).finish(act("Ok", {"type": "delegate", "channel": ws.roblox, "title": "Go", "prompt": "Go"}))
    worker = await ws.next_run(ws.roblox, 1)
    await ws.orch.cancel_run(worker.turn.run.run_id)
    await eventually(lambda: ws.events(ws.home, "everything_task")[-1].payload["status"] == "cancelled")
    assert not ws.events(ws.home, "everything_inbox") and len(ws.runs(ws.home)) == 1


def delegate(ws, title, prompt="Do it", **extra):
    return {"type": "delegate", "channel": ws.roblox, "title": title, "prompt": prompt, **extra}


def steerable(ws):
    ws.factory = ws.orch.runner_factory = SteerableFactory()
    return ws.factory


async def running(ws, channel_id, count=1):
    run = await ws.next_run(channel_id, count)
    await eventually(lambda: ws.store.get_run(run.turn.run.run_id).status == "running")
    return run


def task(ws, title):
    return next(item for item in ws.store.everything_tasks() if item["title"] == title)


async def test_work_for_a_busy_agent_is_steered_into_its_turn(ws):
    steerable(ws)
    await ws.setup(ws.roblox)
    await ws.orch.send_message(ws.roblox, "first")
    busy = await running(ws, ws.roblox)
    await ws.orch.send_message(ws.roblox, "mine")
    (await ws.ask("Go")).finish(act("Ok", delegate(ws, "Go", "theirs")))
    await eventually(lambda: ws.events(ws.roblox, "delivery_steered"))
    prompt = busy.steered[0][0]
    assert "theirs" in prompt and "@chief sent this message" in prompt and '<everything_task title="Go">' in prompt
    steered, = ws.events(ws.roblox, "delivery_steered")
    assert (steered.author_kind, steered.payload["author_handle"]) == ("everything", "chief")
    # The user's own message still waits, and the task lives as long as the turn that took it.
    assert [q.event_seq for q in ws.store.queue(ws.roblox, "awaiting_agent")] == [ws.events(ws.roblox, "message")[1].seq]
    assert len(ws.runs(ws.roblox)) == 1 and task(ws, "Go")["status"] == "running"
    assert [a["agent_id"] for a in ws.orch.everything.state()["tasks"][0]["agents"]] == ["coder"]
    busy.finish("@chief Both done.")
    await eventually(lambda: task(ws, "Go")["status"] == "finished")
    chief = await ws.next_run(ws.home, 2)
    inbox, = ws.events(ws.home, "everything_inbox")
    assert (inbox.payload["type"], inbox.payload["task_id"]) == ("report", task(ws, "Go")["task_id"])
    # A follow-up after that starts normally, on the task's own chain.
    chief.finish(act("One more.", {"type": "follow_up", "task": task(ws, "Go")["task_id"], "prompt": "Also this"}))
    await eventually(lambda: task(ws, "Go")["status"] == "running" and task(ws, "Go")["carrier_chain_id"] is None)


async def test_a_turn_that_cannot_be_steered_is_stopped_for_new_work(ws):
    await ws.setup(ws.roblox)
    await ws.orch.send_message(ws.roblox, "first")
    busy = await running(ws, ws.roblox)
    await ws.orch.send_message(ws.roblox, "mine")
    (await ws.ask("Go")).finish(act("Ok", delegate(ws, "Go", "theirs")))
    fresh = await ws.next_run(ws.roblox, 2)
    assert busy.cancelled and ws.store.get_run(busy.turn.run.run_id).status == "cancelled"
    # What the user had queued goes along instead of holding the new work back.
    assert [ws.store.get_event(ws.roblox, seq).payload["text"] for seq in fresh.turn.delivery_seqs] == ["mine", "theirs"]
    assert "stopped your previous turn" in fresh.turn.prompt
    assert "stopped coder's turn" in ws.events(ws.roblox, "system")[-1].payload["text"]
    fresh.finish("@chief Done.")
    await eventually(lambda: task(ws, "Go")["status"] == "finished")
    assert not ws.orch.everything._interrupted


async def test_a_task_stopped_for_another_says_why_without_waking_everything(ws):
    await ws.setup(ws.roblox)
    (await ws.ask("Go")).finish(act("Ok", delegate(ws, "Old")))
    await running(ws, ws.roblox)
    (await ws.ask("Now this", 2)).finish(act("Ok", delegate(ws, "New")))
    await ws.next_run(ws.roblox, 2)
    await eventually(lambda: task(ws, "Old")["status"] == "cancelled")
    assert task(ws, "Old")["error"] == 'Stopped to start "New"' and task(ws, "New")["status"] == "running"
    assert not ws.events(ws.home, "everything_inbox")


async def test_tasks_for_one_agent_in_one_message_share_a_turn(ws):
    await ws.setup(ws.roblox)
    (await ws.ask("Go")).finish(act("Ok", delegate(ws, "One"), delegate(ws, "Two"), delegate(ws, "Three", agent="tester")))
    await ws.next_run(ws.roblox, 2)
    coder, tester = sorted(ws.runs(ws.roblox), key=lambda run: run.turn.agent.agent_id)
    assert len(coder.turn.delivery_seqs) == 2 and "One; Two" in coder.turn.prompt
    coder.finish("@chief Both done.")
    await eventually(lambda: task(ws, "One")["status"] == task(ws, "Two")["status"] == "finished")
    assert task(ws, "Three")["status"] == "running" and not tester.cancelled
    await ws.next_run(ws.home, 2)
    inbox, = ws.events(ws.home, "everything_inbox")
    assert set(inbox.payload["task_ids"]) == {task(ws, "One")["task_id"], task(ws, "Two")["task_id"]}


async def test_a_turn_that_refuses_steering_gets_a_moment_to_end(ws, monkeypatch):
    steerable(ws).accept = False
    await ws.setup(ws.roblox)
    await ws.orch.send_message(ws.roblox, "first")
    ending = await running(ws, ws.roblox)
    (await ws.ask("Go")).finish(act("Ok", delegate(ws, "Go")))
    await eventually(lambda: ws.store.queue(ws.roblox, "awaiting_agent"))
    await asyncio.sleep(0.25)
    ending.finish("My answer")
    stuck = await running(ws, ws.roblox, 2)
    assert not ending.cancelled and ws.store.get_run(ending.turn.run.run_id).status == "completed"
    monkeypatch.setattr("lgt.everything.STEER_PATIENCE_SECONDS", 0.2)
    (await ws.ask("And this", 2)).finish(act("Ok", delegate(ws, "Next")))
    await ws.next_run(ws.roblox, 3)
    assert stuck.cancelled


def test_older_task_tables_gain_the_carrier_column(tmp_path):
    store = Store(tmp_path / "db.sqlite")
    store.conn.execute("ALTER TABLE everything_tasks DROP COLUMN carrier_chain_id")
    store.close()
    store = Store(tmp_path / "db.sqlite")
    assert store.everything_tasks(channel_id="none", chain_id=1) == []
    store.close()


@pytest.mark.parametrize("text", ["@chief what's left?", "Ask @Chief: what's left?"])
async def test_user_mention_from_an_unconnected_channel_reaches_only_everything(ws, text):
    await ws.setup()
    event = await ws.orch.send_message(ws.docs, text)
    chief = await ws.next_run(ws.home, 1)
    assert "what's left?" in chief.turn.prompt and '"channels": []' in chief.turn.prompt
    assert not ws.runs(ws.docs)
    routing, = ws.events(ws.docs, "routing_decision")
    assert (routing.payload["method"], routing.payload["agents"]) == ("everything", [])
    chief.finish("Nothing.")
    await eventually(lambda: ws.events(ws.home, "message"))
    # The answer never appears in the channel the user wrote from.
    assert [e.seq for e in ws.events(ws.docs, "message")] == [event.seq]


async def test_mention_works_from_a_dm_and_alongside_another_agent(ws):
    await ws.setup()
    await ws.orch.send_message(ws.store.get_agent("coder").dm_channel_id, "tell @chief hi")
    await ws.next_run(ws.home, 1)
    await ws.orch.send_message(ws.roblox, "@tester and @chief look")
    assert (await ws.next_run(ws.roblox, 1)).turn.agent.agent_id == "tester"
    assert len(ws.events(ws.home, "everything_inbox")) == 2


@pytest.mark.parametrize("connected", [True, False])
@pytest.mark.parametrize("text", ["@chief need a decision", "<@chief:delegation> need a decision",
                                  "<@everything:handoff> need a decision"])
async def test_agents_reach_everything_only_from_connected_channels(ws, connected, text):
    await ws.setup(*([ws.docs] if connected else []))
    await ws.orch.send_message(ws.docs, "go")
    (await ws.next_run(ws.docs, 1)).finish(text)
    await eventually(lambda: not ws.store.list_runs(ws.docs, active_only=True))
    assert ws.store.list_runs(ws.docs)[0].status == "completed"
    blocked = [e for e in ws.events(ws.docs, "system") if e.payload.get("code") == "everything_not_connected"]
    assert bool(blocked) is not connected
    if connected:
        await eventually(lambda: ws.events(ws.home, "everything_inbox"))
    else:
        assert not ws.events(ws.home, "everything_inbox")


async def test_alias_is_plain_text_until_everything_is_set_up(ws):
    await ws.orch.send_message(ws.docs, "@chief hello")
    assert (await ws.next_run(ws.docs, 1)).turn.agent.agent_id == "tester"


async def test_alias_and_handles_cannot_collide(ws):
    with pytest.raises(WorkspaceError, match="already uses"):
        await ws.setup(alias="Coder")
    await ws.setup()
    with pytest.raises(WorkspaceError, match="reserved"):
        ws.orch.put_agent(Agent("new", "chief", "n", "", "codex", "", ""))
    await ws.orch.everything.update(alias="boss")
    ws.orch.put_agent(Agent("new", "chief", "n", "", "codex", "", ""))
    with pytest.raises(WorkspaceError, match="already set up"):
        await ws.setup()


async def test_cannot_delegate_to_unconnected_channels_and_is_told_why(ws):
    await ws.setup(ws.docs)
    (await ws.ask("Go")).finish(act("Ok", {"type": "delegate", "channel": ws.roblox, "title": "Go", "prompt": "Go"}))
    await ws.next_run(ws.home, 2)
    inbox, = ws.events(ws.home, "everything_inbox")
    assert inbox.payload["type"] == "action_error" and "not a connected channel" in inbox.payload["text"]
    assert not ws.runs(ws.roblox) and not ws.store.everything_tasks()


async def test_a_rejected_action_is_retried_once_then_shown_to_the_user(ws):
    await ws.setup(ws.docs)
    wrong = {"type": "delegate", "channel": ws.roblox, "title": "Go", "prompt": "Go"}
    (await ws.ask("Go")).finish(act("On it", wrong))
    (await ws.next_run(ws.home, 2)).finish(act("On it", wrong))
    await eventually(lambda: len(ws.events(ws.home, "everything_inbox")) == 2)
    await asyncio.sleep(0.05)
    assert len(ws.runs(ws.home)) == 2
    first, second = [event for event in ws.events(ws.home, "message") if event.author_kind == "agent"]
    assert "everything" not in first.payload
    assert "not a connected channel" in second.payload["everything"]["failed"]


async def test_automatic_rounds_are_limited_until_the_user_writes(tmp_path):
    ws = Workspace(tmp_path, everything_max_rounds=1)
    try:
        await ws.setup(ws.docs)
        go = {"type": "delegate", "channel": ws.docs, "title": "Go", "prompt": "Go"}
        (await ws.ask("Go")).finish(act("Ok", go))
        (await ws.next_run(ws.docs, 1)).finish("done")
        (await ws.next_run(ws.home, 2)).finish(act("Again", go))
        await eventually(lambda: len(ws.events(ws.home, "everything_inbox")) == 2)
        assert "Too many automatic rounds" in ws.events(ws.home, "everything_inbox")[1].payload["text"]
        assert len(ws.store.everything_tasks()) == 1
        (await ws.ask("Go on", 3)).finish(act("Ok", go))
        await ws.next_run(ws.docs, 2)
    finally:
        await ws.orch.close()
        ws.store.close()


async def test_replies_while_delegated_work_fills_every_run_slot(tmp_path):
    ws = Workspace(tmp_path, concurrent_runs=1)
    try:
        await ws.setup(ws.docs)
        await ws.orch.send_message(ws.docs, "long job")
        await ws.next_run(ws.docs, 1)
        await ws.ask("Still there?")
    finally:
        await ws.orch.close()
        ws.store.close()


async def test_requested_summaries_wake_the_agent_once(ws):
    await ws.setup(ws.docs, ws.roblox)
    await eventually(lambda: all(c["summary_status"] == "ready" for c in ws.orch.everything.state()["channels"]))
    await ws.orch.send_message(ws.docs, "news")
    (await ws.ask("What's new?")).finish(act("Checking.", {"type": "summarize", "channels": [ws.docs, ws.roblox]}))
    chief = await ws.next_run(ws.home, 2)
    assert len(ws.events(ws.home, "everything_inbox")) == 1
    assert '"summary": "summary 1"' in chief.turn.prompt
    assert [r.turn.agent.agent_id for r in ws.runs(ws.docs)] == ["tester"]


async def test_question_is_answered_once(ws):
    await ws.setup()
    (await ws.ask("Make a site")).finish(act("", {"type": "ask", "question": "Which stack?", "options": ["Vite", "Next"]}))
    await eventually(lambda: len(ws.events(ws.home, "message")) == 2)
    question = ws.events(ws.home, "message")[-1]
    assert question.payload["text"] == "Which stack?"
    answer = await ws.orch.send_message(ws.home, "Vite", answers_seq=question.seq)
    assert answer.payload["answers_seq"] == question.seq
    assert 'asked "Which stack?"' in (await ws.next_run(ws.home, 2)).turn.prompt
    with pytest.raises(WorkspaceError, match="already answered"):
        await ws.orch.send_message(ws.home, "Next", answers_seq=question.seq)


PROPOSAL = {"type": "propose_channel", "name": "site", "purpose": "The marketing site.", "reason": "New work",
            "agents": ["tester"], "new_agents": [{"handle": "coder", "name": "Web Dev", "description": "Builds sites",
                                                  "harness": "nope", "model": "nope", "system_prompt": "Build."}],
            "primary": "coder", "first_task": {"title": "Scaffold", "prompt": "Scaffold it"}}


async def propose(ws, action):
    (await ws.ask("New thing")).finish(act("How about this?", action))
    await eventually(lambda: len(ws.events(ws.home, "message")) == 2)
    event = ws.events(ws.home, "message")[-1]
    return event.seq, event.payload["everything"]["proposals"][0]


async def test_channel_is_created_only_after_approval_and_starts_its_first_task(ws):
    await ws.setup()
    channels = len(ws.store.list_channels())
    seq, proposal = await propose(ws, PROPOSAL)
    draft, = proposal["new_agents"]
    # The suggestion is completed to something valid: a free handle and an installed CLI and model.
    assert (draft["handle"], draft["harness"], draft["model"]) == ("coder-2", "codex", "fast")
    assert proposal["primary"] == "coder-2" and len(ws.store.list_channels()) == channels

    with pytest.raises(WorkspaceError, match="already taken"):
        await ws.orch.everything.approve(seq, proposal["proposal_id"], new_agents=[{**draft, "handle": "lead"}])
    assert len(ws.store.list_agents()) == 3

    event = await ws.orch.everything.approve(seq, proposal["proposal_id"], name="website")
    created = event.payload["channel_id"]
    assert ws.store.get_channel(created).name == "website"
    entry, = ws.orch.everything.state()["channels"]
    assert (entry["channel_id"], entry["purpose"]) == (created, "The marketing site.")
    worker = await ws.next_run(created, 1)
    assert worker.turn.agent.handle == "coder-2" and "Scaffold it" in worker.turn.prompt
    with pytest.raises(WorkspaceError, match="already answered"):
        await ws.orch.everything.decline(seq, proposal["proposal_id"])


async def test_declining_creates_nothing(ws):
    await ws.setup()
    seq, proposal = await propose(ws, PROPOSAL)
    await ws.orch.everything.decline(seq, proposal["proposal_id"])
    assert len(ws.store.list_agents()) == 3 and not ws.orch.everything.state()["channels"]
    assert "declined" in (await ws.ask("ok", 2)).turn.prompt


async def test_agent_proposal_joins_a_connected_channel(ws):
    await ws.setup(ws.docs)
    seq, proposal = await propose(ws, {"type": "propose_agent", "channel": "docs", "reason": "Needs an editor",
                                       "agent": {"handle": "editor", "name": "Editor", "system_prompt": "Edit."}})
    event = await ws.orch.everything.approve(seq, proposal["proposal_id"])
    assert event.payload["agent_ids"][0] in {m["member_id"] for m in ws.store.members(ws.docs)}


async def test_changing_or_retiring_the_agent(ws):
    await ws.setup()
    await ws.orch.everything.update(agent_id="coder")
    assert ws.orch.everything.state()["agent_id"] == "coder"
    assert (await ws.ask("hi")).turn.agent.agent_id == "coder"
    await ws.orch.retire_agent("coder")
    assert ws.orch.everything.state()["agent_id"] is None
    with pytest.raises(WorkspaceError):
        await ws.orch.send_message(ws.home, "hi")
    await ws.orch.everything.update(agent_id="lead")
    assert (await ws.ask("hi", 2)).turn.agent.agent_id == "lead"


async def test_everything_cannot_be_changed_like_a_channel(ws):
    await ws.setup()
    for change in (ws.orch.patch_channel(ws.home, archived=True), ws.orch.patch_channel(ws.home, focus_mode=True),
                   ws.orch.set_channel_cwd(ws.home, None), ws.orch.remove_member(ws.home, "lead"),
                   ws.orch.send_message(ws.home, "/skill go")):
        with pytest.raises(WorkspaceError):
            await change
    with pytest.raises(WorkspaceError):
        ws.orch.add_member(ws.home, "coder")
    with pytest.raises(WorkspaceError):
        ws.orch.everything.connect(ws.home)


async def test_restart_delivers_pending_tasks_and_settles_interrupted_ones(tmp_path):
    ws = Workspace(tmp_path)
    await ws.setup(ws.docs)
    (await ws.ask("Go")).finish(act("Ok", {"type": "delegate", "channel": ws.docs, "title": "Go", "prompt": "Go"}))
    await ws.next_run(ws.docs, 1)
    running, = ws.store.everything_tasks()
    ws.store.put_everything_task({"task_id": "waiting", "source_seq": running["source_seq"], "channel_id": ws.roblox,
                                  "title": "Later", "prompt": "Later", "depth": 0})
    ws.orch._closing = True  # A crash: nothing gets to record how the run ended.
    for task in [*ws.orch._run_tasks.values(), *ws.orch.everything._background]:
        task.cancel()
    factory = ControlledFactory()
    again = Orchestrator(ws.store, ws.orch.settings, factory, lambda *_: True, human_id="local",
                         summarizer=ws.summarizer, harness_registry=Registry())
    try:
        await again.start()
        await eventually(lambda: ws.store.get_everything_task("waiting")["status"] == "running")
        assert ws.store.get_everything_task(running["task_id"])["status"] == "failed"
    finally:
        await again.close()
        ws.store.close()


def reopen(ws):
    """The same workspace after its backend ended, with fresh CLIs."""
    ws.factory = ControlledFactory()
    ws.orch = Orchestrator(ws.store, ws.orch.settings, ws.factory, lambda *_: True, human_id="local",
                           summarizer=ws.summarizer, harness_registry=Registry())
    return ws.orch


async def test_quitting_tells_everything_what_was_cut_off(ws):
    await ws.setup(ws.docs, ws.roblox)
    (await ws.ask("Do both")).finish(act("On it.", delegate(ws, "Fix jump", "Fix it"),
                                         {"type": "delegate", "channel": ws.docs, "title": "Write docs", "prompt": "Go"}))
    worker = await running(ws, ws.roblox)
    await running(ws, ws.docs)
    await ws.orch.cancel_run(ws.runs(ws.docs)[-1].turn.run.run_id)
    await eventually(lambda: task(ws, "Write docs")["status"] == "cancelled")
    await ws.orch.close()
    assert ws.store.get_run(worker.turn.run.run_id).error["code"] == "interrupted"
    await reopen(ws).start()
    prompt = (await ws.next_run(ws.home, 1)).turn.prompt
    assert task(ws, "Fix jump")["error"] == "Lgt was quit while this was running"
    # Only the quit cut this one off. The user stopped the other.
    entry, = ws.events(ws.home, "everything_inbox")
    assert entry.payload["type"] == "task_interrupted" and entry.payload["task_ids"] == [task(ws, "Fix jump")["task_id"]]
    assert "Fix jump" in entry.payload["text"] and "Write docs" not in entry.payload["text"]
    assert "[inbox: task_interrupted" in prompt
    # Nothing restarts by itself.
    assert not ws.runs(ws.roblox) and not ws.runs(ws.docs)
    ws.runs(ws.home)[0].finish("The jump fix was cut off. Pick it up again?")
    (await ws.ask("Yes", 2)).finish(act("On it.", {
        "type": "follow_up", "task": task(ws, "Fix jump")["task_id"], "prompt": "Finish the rest"}))
    assert "Finish the rest" in (await ws.next_run(ws.roblox, 1)).turn.prompt


async def test_everything_hears_about_all_cut_off_work_at_once(ws):
    await ws.setup(ws.docs, ws.roblox)
    (await ws.ask("Do both")).finish(act("On it.", delegate(ws, "Fix jump", "Fix it"),
                                         {"type": "delegate", "channel": ws.docs, "title": "Write docs", "prompt": "Go"}))
    await running(ws, ws.roblox)
    await running(ws, ws.docs)
    await ws.ask("And the weather?", 2)
    await ws.orch.close()
    await reopen(ws).start()
    prompt = (await ws.next_run(ws.home, 1)).turn.prompt
    entry, = ws.events(ws.home, "everything_inbox")
    assert '"Fix jump" in #roblox' in entry.payload["text"] and '"Write docs" in #docs' in entry.payload["text"]
    assert entry.payload["owes_reply"] == "user" and "And the weather?" in prompt
    await asyncio.sleep(0.05)
    assert len(ws.runs(ws.home)) == 1


async def test_quitting_during_an_answer_answers_after_reopening(ws):
    await ws.setup(ws.docs)
    (await ws.ask("First")).finish("One.")
    await eventually(lambda: not ws.store.list_runs(ws.home, active_only=True))
    await ws.ask("Second", 2)
    await ws.orch.close()
    await reopen(ws).start()
    again = await ws.next_run(ws.home, 1)
    assert "Second" in again.turn.prompt and "[inbox: answer_interrupted" in again.turn.prompt
    again.finish("Two.")
    await eventually(lambda: not ws.store.list_runs(ws.home, active_only=True))
    # Answered, so another restart leaves it alone.
    await ws.orch.close()
    await reopen(ws).start()
    await asyncio.sleep(0.05)
    assert not ws.runs(ws.home)


async def test_http_contract(ws):
    app = create_app(ws.orch)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1") as client:
            assert (await client.get("/everything")).json()["channel_id"] is None
            created = await client.post("/everything", json={"agent_id": "lead", "channel_ids": [ws.docs]})
            assert created.status_code == 201, created.text
            home = created.json()["channel_id"]
            assert [c["everything"] for c in (await client.get("/channels")).json() if c["channel_id"] == home] == [True]
            assert len((await client.put(f"/everything/channels/{ws.roblox}")).json()["channels"]) == 2
            assert (await client.post(f"/everything/channels/{ws.docs}/summary")).status_code == 202
            assert len((await client.delete(f"/everything/channels/{ws.roblox}")).json()["channels"]) == 1
            assert (await client.patch("/everything", json={"alias": "boss"})).json()["alias"] == "boss"
            assert (await client.patch("/everything", json={})).status_code == 422


async def test_everything_is_left_out_of_finished_work(ws):
    await ws.setup()
    (await ws.ask("hi")).finish("Hey!")
    await eventually(lambda: not ws.store.list_runs(ws.home, active_only=True))
    assert ws.store.finished_work("local") == []


async def test_claude_gets_no_tools_in_everything(ws):
    await ws.setup()
    turn = (await ws.ask("hi")).turn
    argv = ClaudeRunner.argv(type("Fake", (), {"command": ("claude",)})(), turn)
    assert argv[argv.index("--tools") + 1] == "" and "bypassPermissions" not in argv
