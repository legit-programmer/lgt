"""Steering a queued message into its recipient's running turn."""
from __future__ import annotations

import pytest

from lgt.context import render_delta, render_steer
from lgt.models import Agent, WorkspaceError
from lgt.orchestrator import Orchestrator
from lgt.store import Store
from tests.support import ControlledFactory, ControlledRunner, eventually, settings


class SteerableRunner(ControlledRunner):
    def __init__(self, factory):
        super().__init__(factory)
        self.steered = []

    async def steer(self, prompt, attachments=()):
        if not self.factory.accept:
            return False
        self.steered.append((prompt, attachments))
        return True


class SteerableFactory(ControlledFactory):
    def __init__(self):
        super().__init__()
        self.accept = True

    def __call__(self, harness):
        return SteerableRunner(self) if harness == "codex" else ControlledRunner(self)


@pytest.fixture
async def workspace(tmp_path):
    store = Store(tmp_path / "db.sqlite")
    factory = SteerableFactory()
    orch = Orchestrator(store, settings(tmp_path / "data"), factory,
                        lambda harness, sid, cwd: True, human_id="local")
    orch.put_agent(Agent("alpha", "alpha", "alpha", "alpha specialist", "codex", "", "help"))
    orch.put_agent(Agent("gem", "gem", "gem", "gemini specialist", "gemini", "", "help"))
    channel = orch.create_channel("test", agent_ids=["alpha", "gem"], primary_agent_id="alpha")
    await orch.patch_channel(channel.channel_id, focus_mode=True)
    await orch.start()
    yield orch, store, factory, channel.channel_id
    await orch.close()
    store.close()


async def busy(orch, factory, cid, agent="alpha", count=1):
    await orch.send_message(cid, "first task", [agent])
    await eventually(lambda: len(factory.started) == count)
    runner = factory.started[-1]
    await eventually(lambda: orch.store.list_runs(cid, active_only=True)[-1].status == "running")
    return runner


@pytest.mark.asyncio
async def test_steering_delivers_into_running_turn_and_is_not_resent(workspace):
    orch, store, factory, cid = workspace
    runner = await busy(orch, factory, cid)
    queued = await orch.send_message(cid, "also check the tests", ["alpha"])
    [item] = orch.queue_items(cid)
    assert item["steerable"] is True

    event = await orch.steer_delivery(cid, queued.seq)
    assert event.kind == "delivery_steered"
    assert event.payload == {"target_seq": queued.seq, "agent_id": "alpha", "run_id": runner.turn.run.run_id}
    assert orch.queue_items(cid) == []
    [(prompt, attachments)] = runner.steered
    assert "<steering>" in prompt and "[local] also check the tests" in prompt and attachments == ()

    runner.finish("checked both")
    await eventually(lambda: store.get_session("alpha", cid) is not None)
    await orch.send_message(cid, "next", ["alpha"])
    await eventually(lambda: len(factory.started) == 2)
    following = factory.started[1].turn
    assert following.run.session_mode == "resume"
    assert "also check the tests" not in following.prompt and "[local] next" in following.prompt
    # A cold rebuild still shows the steered message in its place in history.
    cold = render_delta(store, "alpha", cid, 1, following.run.delta_end_seq, "cold")
    assert cold.index("first task") < cold.index("also check the tests") < cold.index("checked both")


@pytest.mark.asyncio
async def test_refused_steering_leaves_message_queued_for_next_turn(workspace):
    orch, store, factory, cid = workspace
    runner = await busy(orch, factory, cid)
    queued = await orch.send_message(cid, "late addition", ["alpha"])
    factory.accept = False
    with pytest.raises(WorkspaceError, match="stays queued"):
        await orch.steer_delivery(cid, queued.seq)
    assert [item["event_seq"] for item in orch.queue_items(cid)] == [queued.seq]
    assert "delivery_steered" not in [e.kind for e in store.events(cid)]

    runner.finish()
    await eventually(lambda: len(factory.started) == 2)
    assert "late addition" in factory.started[1].turn.prompt


@pytest.mark.asyncio
async def test_steering_requires_a_running_steerable_turn(workspace):
    orch, store, factory, cid = workspace
    gem = await busy(orch, factory, cid, agent="gem")
    queued = await orch.send_message(cid, "for gem", ["gem"])
    assert orch.queue_items(cid)[0]["steerable"] is False
    with pytest.raises(WorkspaceError, match="cannot take messages during a run"):
        await orch.steer_delivery(cid, queued.seq)
    gem.finish()
    await eventually(lambda: len(factory.started) == 2)
    with pytest.raises(WorkspaceError, match="no queued delivery"):
        await orch.steer_delivery(cid, queued.seq)


@pytest.mark.asyncio
async def test_steering_and_cancelling_are_exclusive_and_agent_messages_are_not_steerable(workspace):
    orch, store, factory, cid = workspace
    runner = await busy(orch, factory, cid)
    first = next(e for e in store.events(cid) if e.kind == "message")
    delegated = store.append_event(cid, "message", "agent", "gem", {"text": "please help"},
                                   chain_id=first.chain_id)
    store.enqueue(cid, delegated.seq, "alpha", task_owner_id="gem")
    await orch._call(cid, lambda: orch._pump(cid))
    assert orch.queue_items(cid)[0]["steerable"] is False
    with pytest.raises(WorkspaceError, match="only your own messages"):
        await orch.steer_delivery(cid, delegated.seq)

    queued = await orch.send_message(cid, "mine", ["alpha"])
    item = next(q for q in store.queue(cid, event_seq=queued.seq))
    orch._steering[item.queue_id] = runner.turn.run.run_id
    with pytest.raises(WorkspaceError, match="being steered"):
        await orch.cancel_delivery(cid, queued.seq)
    runner.finish()
    await eventually(lambda: len(factory.started) == 2)
    # The pump left the reserved item alone and dispatched only the other one.
    assert factory.started[1].turn.delivery_seqs == (delegated.seq,)


@pytest.mark.asyncio
async def test_edit_after_steering_invalidates_the_session(workspace):
    orch, store, factory, cid = workspace
    runner = await busy(orch, factory, cid)
    queued = await orch.send_message(cid, "use red", ["alpha"])
    await orch.edit_message(cid, queued.seq, text="use blue")
    await orch.steer_delivery(cid, queued.seq)
    assert "use blue" in runner.steered[0][0] and "use red" not in runner.steered[0][0]
    runner.finish()
    await eventually(lambda: store.get_session("alpha", cid) is not None)

    await orch.edit_message(cid, queued.seq, text="use green")
    await orch.send_message(cid, "go", ["alpha"])
    await eventually(lambda: len(factory.started) == 2)
    assert factory.started[1].turn.run.session_mode == "cold"
    assert "use green" in factory.started[1].turn.prompt


@pytest.mark.asyncio
async def test_quiet_run_keeps_the_answer_given_before_steering_input(workspace):
    orch, store, factory, cid = workspace
    await orch.patch_channel(cid, focus_mode=False)
    runner = await busy(orch, factory, cid)
    runner.emit("message", text="first answer", phase="final_answer")
    runner.emit("turn_completed")
    runner.emit("tool_call", tool_call_id="t", tool="bash", input={})
    runner.finish("second answer")
    await eventually(lambda: store.list_runs(cid, active_only=True) == [])
    replies = [e.payload["text"] for e in store.events(cid) if e.kind == "message" and e.author_kind == "agent"]
    assert replies == ["first answer", "second answer"]


def test_render_steer_names_the_message_and_its_attachments(tmp_path):
    store = Store(tmp_path / "db.sqlite")
    orch = Orchestrator(store, settings(tmp_path / "data"), ControlledFactory(),
                        lambda *_: True, human_id="local")
    orch.put_agent(Agent("alpha", "alpha", "alpha", "", "codex", "", "help"))
    channel = orch.create_channel("a&b", agent_ids=["alpha"], primary_agent_id="alpha")
    message = store.append_event(channel.channel_id, "message", "human", "local", {
        "text": "look", "attachments": [{"attachment_id": "x", "filename": "f.png",
                                         "media_type": "image/png", "size_bytes": 3}]})
    rendered = render_steer(store, channel.channel_id, message.seq)
    assert rendered.startswith("<steering>\n")
    assert f'<channel name="a&amp;b" new_since="{message.seq - 1}">\n[local] look\n' in rendered
    assert "(attached f.png, image/png, 3 bytes, at unavailable)" in rendered
    store.close()


def test_steer_route_and_queue_flag(tmp_path):
    from fastapi.testclient import TestClient

    from lgt.gateway import create_app
    from tests.test_gateway import ThreadSafeStore, _with_peer

    store = ThreadSafeStore(tmp_path / "db.sqlite")
    factory = SteerableFactory()
    orch = Orchestrator(store, settings(tmp_path / "data"), factory,
                        lambda harness, sid, cwd: True, human_id="local")
    orch.put_agent(Agent("alpha", "alpha", "alpha", "", "codex", "", "help"))
    cid = orch.create_channel("test", agent_ids=["alpha"], primary_agent_id="alpha").channel_id
    with TestClient(_with_peer(create_app(orch)), base_url="http://127.0.0.1") as client:
        client.post(f"/channels/{cid}/messages", json={"text": "work"})
        for _ in range(400):
            runs = client.get(f"/channels/{cid}/runs").json()
            if runs and runs[-1]["status"] == "running":
                break
        queued = client.post(f"/channels/{cid}/messages", json={"text": "steer me"}).json()
        assert client.get(f"/channels/{cid}/queue").json()[0]["steerable"] is True
        assert client.post(f"/channels/{cid}/messages/{queued['seq']}/steer",
                           json={"agent_id": ""}).status_code == 422
        response = client.post(f"/channels/{cid}/messages/{queued['seq']}/steer", json={"agent_id": "@alpha"})
        assert response.status_code == 200
        assert response.json()["kind"] == "delivery_steered"
        assert client.get(f"/channels/{cid}/queue").json() == []
        again = client.post(f"/channels/{cid}/messages/{queued['seq']}/steer")
        assert again.status_code >= 400 and "no queued delivery" in again.text
    store.close()
