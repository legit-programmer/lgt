from __future__ import annotations

import asyncio
import json

import httpx
import pytest

from lgt.gateway import create_app
from lgt.models import Agent, WorkspaceError
from lgt.orchestrator import Orchestrator
from lgt.store import Store
from tests.support import ControlledFactory, eventually, settings


@pytest.fixture
async def workspace(tmp_path):
    store = Store(tmp_path / "db.sqlite")
    factory = ControlledFactory()
    orch = Orchestrator(store, settings(tmp_path / "data"), factory, lambda *_: True, human_id="local")
    for name in ("alpha", "beta", "gamma"):
        orch.put_agent(Agent(name, name, name, "", "codex", "", "help"))
    await orch.start()
    try:
        app = create_app(orch, manage_lifespan=False)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://localhost") as client:
            yield orch, store, factory, client
    finally:
        await orch.close()
        store.close()


def announce(runner, text):
    runner.emit("message", text=text)
    runner.emit("turn_completed")  # Admit the completed message in either Focus mode.


@pytest.mark.parametrize("focus", [True, False], ids=["focus-on", "focus-off"])
@pytest.mark.parametrize("reset_path", ["new", "messages"], ids=["fresh-context", "slash-new"])
async def test_reset_cancels_mixed_deliveries_without_accepting_an_unseen_handoff(workspace, focus, reset_path):
    orch, store, factory, client = workspace
    cid = orch.create_channel("test", agent_ids=["alpha", "beta", "gamma"], primary_agent_id="alpha").channel_id
    await orch.patch_channel(cid, focus_mode=focus)
    await orch.send_message(cid, "Already assigned elsewhere", ["beta", "gamma"])
    await orch.send_message(cid, "Already assigned to alpha", ["alpha"])
    await eventually(lambda: len(factory.started) == 3)
    runners = {runner.turn.agent.agent_id: runner for runner in factory.started}

    announce(runners["alpha"], "<@beta:handoff> Own the old task. <@gamma:delegation> Review the old task.")
    announce(runners["alpha"], "<@beta:delegation> Check the old details.")
    human = await orch.send_message(cid, "Old human follow-up")
    discarded = await orch.send_message(cid, "Explicitly discarded")
    await orch.cancel_delivery(cid, discarded.seq)
    await eventually(lambda: len(orch.queue_items(cid)) == 4)
    pending = store.queue(cid, "awaiting_agent")
    transfers = [store.get_event(cid, q.event_seq) for q in pending if q.agent_id == "beta"]
    handoff, delegation = transfers
    assert handoff.payload["transfers"][0]["mode"] == "handoff"
    expected = {human.seq: ["alpha"], handoff.seq: ["beta", "gamma"], delegation.seq: ["beta"]}
    version = store.get_channel(cid).ownership_version

    subscription = orch.bus.subscribe({cid}, capacity=100)
    try:
        request_body = {"text": "/new"} if reset_path == "messages" else None
        response = await client.post(f"/channels/{cid}/{reset_path}", json=request_body)
        reset = response.raise_for_status().json()
        assert reset["kind"] == "context_reset" and reset["payload"] == {}
        queue_after_reset = (await client.get(f"/channels/{cid}/queue")).json()
        frames = [subscription.queue.get_nowait() for _ in range(subscription.queue.qsize())]
    finally:
        orch.bus.unsubscribe(subscription)

    for agent in ("beta", "gamma"):
        runners[agent].finish("")
    await eventually(lambda: all(run.status in {"running", "completed"} for run in store.list_runs(cid))
                     and all(store.get_run(runners[agent].turn.run.run_id).status == "completed"
                             for agent in ("beta", "gamma")))
    channel = store.get_channel(cid)
    assert (channel.primary_agent_id, channel.ownership_version) == ("alpha", version)
    assert len(store.list_runs(cid)) == 3
    assert queue_after_reset == []
    assert [frame["items"] for frame in frames if frame["type"] == "queue"] == [[]]
    notices = [frame["event"]["payload"] for frame in frames
               if frame["type"] == "event" and frame["event"]["kind"] == "delivery_cancelled"]
    assert {notice["target_seq"]: notice["agent_ids"] for notice in notices} == expected
    assert all(notice["reason"] == "context_reset" and not notice["retracted"] for notice in notices)
    assert all(store.get_queue_item(q.queue_id).state == "cancelled" for q in pending)
    assert store.get_event(cid, human.seq).payload["text"] == "Old human follow-up"
    assert [e.payload["target_seq"] for e in store.events(cid) if e.kind == "message_edit"] == [discarded.seq]

    fresh = await orch.send_message(cid, "New human assignment")
    runners["alpha"].finish("")
    await eventually(lambda: len(factory.started) == 4)
    runner = factory.started[-1]
    assert runner.turn.run.session_mode == "cold"
    assert runner.turn.run.delta_start_seq == reset["seq"] + 1
    assert runner.turn.delivery_seqs == (fresh.seq,)
    for text in ("Already assigned", "Old human follow-up", "Own the old task", "Check the old details", "Explicitly discarded"):
        assert text not in runner.turn.prompt

    announce(runner, "<@beta:handoff> Own the new task.")
    await eventually(lambda: store.get_channel(cid).primary_agent_id == "beta")
    receiver = factory.started[-1].turn
    assignments = json.loads(receiver.prompt.split("</channel_routing>")[0].splitlines()[-1])["assigned_messages"]
    assert len(assignments) == 1 and assignments[0]["seq"] == receiver.run.trigger_seq
    assert assignments[0]["text"] == "<@beta:handoff> Own the new task."
    assert assignments[0]["transfer"]["mode"] == "handoff"
    accepted = [e.payload["message_seq"] for e in store.events(cid)
                if e.kind == "agent_transfer" and e.payload["status"] == "accepted"]
    assert accepted == [receiver.run.trigger_seq]


@pytest.mark.parametrize("accepted", [True, False], ids=["steer-accepted", "steer-refused"])
async def test_in_flight_steer_settles_without_crossing_into_the_next_turn(workspace, monkeypatch, accepted):
    orch, store, factory, _ = workspace
    cid = store.get_agent("alpha").dm_channel_id
    await orch.send_message(cid, "Keep the current turn busy")
    await eventually(lambda: any(run.status == "running" for run in store.list_runs(cid)))
    [runner] = factory.started
    reserved = await orch.send_message(cid, "Steer this original text")
    ordinary = await orch.send_message(cid, "Drop this queued DM")
    entered = asyncio.Event()
    release = asyncio.Event()

    async def steer(prompt, files):
        assert "Steer this original text" in prompt
        entered.set()
        await release.wait()
        return accepted

    monkeypatch.setattr(runner, "steer", steer, raising=False)
    task = asyncio.create_task(orch.steer_delivery(cid, reserved.seq))
    try:
        await eventually(entered.is_set)
        await orch.new_context(cid)
        assert [item["event_seq"] for item in orch.queue_items(cid)] == [reserved.seq]
    finally:
        release.set()
        if accepted:
            assert (await task).kind == "delivery_steered"
        else:
            with pytest.raises(WorkspaceError, match="Fresh context"):
                await task

    assert orch.queue_items(cid) == []
    assert [q.state for q in store.queue(cid, event_seq=reserved.seq)] == ["dispatched" if accepted else "cancelled"]
    assert [q.state for q in store.queue(cid, event_seq=ordinary.seq)] == ["cancelled"]
    fresh = await orch.send_message(cid, "New DM assignment")
    runner.finish("")
    await eventually(lambda: len(factory.started) == 2)
    turn = factory.started[1].turn
    assert turn.delivery_seqs == (fresh.seq,)
    assert "New DM assignment" in turn.prompt and "Steer this original text" not in turn.prompt


async def test_startup_cancels_pending_work_left_behind_by_an_older_reset(workspace):
    orch, store, _, _ = workspace
    cid = store.get_agent("alpha").dm_channel_id
    await orch.close()

    # Recreate the durable state a previous backend could leave on shutdown.
    for state in ("awaiting_route", "awaiting_agent"):
        old = store.append_event(cid, "message", "human", "local", {"text": "Old work"})
        store.enqueue(cid, old.seq, "alpha" if state == "awaiting_agent" else None, state=state)
    reset = store.append_event(cid, "context_reset", "human", "local", {})
    new = store.append_event(cid, "message", "human", "local", {"text": "New work"})
    store.enqueue(cid, new.seq, "alpha")

    factory = ControlledFactory()
    restarted = Orchestrator(store, orch.settings, factory, lambda *_: True, human_id="local")
    try:
        await restarted.start()
        await eventually(lambda: len(factory.started) == 1)
        assert factory.started[0].turn.delivery_seqs == (new.seq,)
        assert [q.state for q in store.queue(cid)] == ["cancelled", "cancelled", "dispatched"]
        notices = [e.payload for e in store.events(cid) if e.kind == "delivery_cancelled"]
        assert [(notice["target_seq"], notice["reason"]) for notice in notices] == [
            (reset.seq - 2, "context_reset"), (reset.seq - 1, "context_reset"),
        ]
    finally:
        await restarted.close()
