"""Steering a queued message into its recipient's running turn."""
from __future__ import annotations

import asyncio
import json
import socket
from dataclasses import replace

import pytest
import uvicorn
import websockets

from lgt.context import render_delta, render_steer
from lgt.gateway import create_app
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
        if self.factory.steer_ack is not None:
            await self.factory.steer_ack.wait()
        return True


class SteerableFactory(ControlledFactory):
    def __init__(self):
        super().__init__()
        self.accept = True
        self.steer_ack: asyncio.Event | None = None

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

    edits_through_seq = store.get_channel(cid).next_seq - 1
    event = await orch.steer_delivery(cid, queued.seq)
    assert event.kind == "delivery_steered"
    assert event.payload == {
        "target_seq": queued.seq, "agent_id": "alpha", "run_id": runner.turn.run.run_id,
        "edits_through_seq": edits_through_seq,
    }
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


@pytest.mark.parametrize("outcome", ["completed", "cancelled"])
@pytest.mark.parametrize("overflow", [False, True], ids=["replay", "overflow"])
@pytest.mark.asyncio
async def test_reconnect_snapshots_replace_offline_queue_changes(workspace, outcome, overflow):
    orch, store, factory, cid = workspace
    runner = await busy(orch, factory, cid)
    # A second recipient already received the message, so cancelling the
    # pending delivery leaves the message visible (and no longer queued).
    queued = await orch.send_message(cid, "later", ["alpha", "gem"])
    await eventually(lambda: len(factory.started) == 2)
    factory.started[1].finish()
    await eventually(lambda: store.get_run(factory.started[1].turn.run.run_id).status == "completed")
    other = orch.create_channel("other", agent_ids=["alpha"], primary_agent_id="alpha")
    await busy(orch, factory, other.channel_id, count=3)
    await orch.send_message(other.channel_id, "still pending", ["alpha"])
    [item] = orch.queue_items(cid)
    assert item["event_seq"] == queued.seq and item["steerable"] is True
    retained = orch.queue_items(other.channel_id)
    assert len(retained) == 1 and retained[0]["steerable"] is True

    async def handshake(ws, last_id):
        await ws.send(json.dumps({"last_id": last_id}))
        frames = []
        async with asyncio.timeout(5):
            while True:
                frame = json.loads(await ws.recv())
                frames.append(frame)
                if frame["type"] == "workspace_settings":
                    return frames

    # Exercise the real gateway's handshake and durable replay, with the
    # existing controlled, steerable runner and a scratch SQLite store.
    server = uvicorn.Server(uvicorn.Config(create_app(orch, manage_lifespan=False),
                                           lifespan="off", log_level="error"))
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        url = f"ws://127.0.0.1:{listener.getsockname()[1]}/ws"
        task = asyncio.create_task(server.serve(sockets=[listener]))
        try:
            await eventually(lambda: server.started)
            async with websockets.connect(url, proxy=None) as ws:
                initial = await handshake(ws, None)
                assert initial[0]["type"] == "cursor"
                cursor = initial[0]["last_id"]
                queues = {f["channel_id"]: f["items"] for f in initial if f["type"] == "queue"}
                assert queues[cid] == [item] and queues[other.channel_id] == retained
            await eventually(lambda: not orch.bus._subscriptions)

            if outcome == "completed":
                runner.finish()
                await eventually(lambda: len(factory.started) == 4)
                assert factory.started[-1].turn.delivery_seqs == (queued.seq,)
                factory.started[-1].finish()
                await eventually(lambda: not store.list_runs(cid, active_only=True))
            else:
                cancelled = await orch.cancel_delivery(cid, queued.seq)
                assert cancelled.payload["retracted"] is False
                runner.finish()
                await eventually(lambda: not store.list_runs(cid, active_only=True))
            assert orch.queue_items(cid) == []
            assert orch.queue_items(other.channel_id) == retained

            head = store.event_head()
            channel_ids = {c.channel_id for c in store.list_channels(orch.human_id)}
            missed = store.replay(cursor, sorted(channel_ids), orch.settings.replay_cap)
            assert len(missed) > 1
            if overflow:
                orch.settings = replace(orch.settings, replay_cap=1)
            async with websockets.connect(url, proxy=None) as ws:
                frames = await handshake(ws, cursor)
                if overflow:
                    assert frames[0] == {"type": "resync", "channels": sorted(channel_ids), "last_id": head}
                    assert not any(f["type"] == "event" for f in frames)
                else:
                    assert [f["event"]["id"] for f in frames[:len(missed)]] == [e.id for e in missed]
                snapshot_frames = [f for f in frames if f["type"] == "queue"]
                assert snapshot_frames == [
                    {"type": "queue", "channel_id": channel_id,
                     "items": retained if channel_id == other.channel_id else []}
                    for channel_id in sorted(channel_ids)
                ]
                assert frames.index(snapshot_frames[0]) == (1 if overflow else len(missed))
        finally:
            server.should_exit = True
            await asyncio.wait_for(task, 5)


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


@pytest.mark.parametrize("when", ["before", "pending", "after", "reset"])
@pytest.mark.asyncio
async def test_steering_edits_respect_the_captured_prompt(workspace, when):
    orch, store, factory, cid = workspace
    runner = await busy(orch, factory, cid)
    queued = await orch.send_message(cid, "use red", ["alpha"])
    captured_edit = await orch.edit_message(cid, queued.seq, text="use blue")
    factory.steer_ack = asyncio.Event()
    task = asyncio.create_task(orch.steer_delivery(cid, queued.seq))
    try:
        await eventually(lambda: bool(runner.steered))
        [(prompt, _)] = runner.steered
        assert "use blue" in prompt and "use red" not in prompt
        if when == "reset":
            reset = await orch.new_context(cid)
        if when in {"pending", "reset"}:
            edit = await orch.edit_message(cid, queued.seq, text="use green")
            assert not task.done()
    finally:
        factory.steer_ack.set()
        acknowledgement = await task

    if when == "pending":
        assert runner.turn.run.delta_end_seq < queued.seq < captured_edit.seq < edit.seq < acknowledgement.seq
        assert store.get_event(cid, acknowledgement.seq).payload["edits_through_seq"] == captured_edit.seq
    if when == "after":
        await orch.edit_message(cid, queued.seq, text="use green")
    next_message = await orch.send_message(cid, "review the sample", ["alpha"])
    assert [item["event_seq"] for item in orch.queue_items(cid)] == [next_message.seq]
    runner.finish()
    await eventually(lambda: len(factory.started) == 2)
    following = factory.started[1].turn
    assert following.delivery_seqs == (next_message.seq,)
    routing = following.prompt.split("\n</channel_routing>\n", 1)[0]
    assignments = json.loads(routing.rsplit("\n", 1)[1])["assigned_messages"]
    assert [item["seq"] for item in assignments] == [next_message.seq]
    assert "use red" not in following.prompt and "use blue" not in following.prompt
    if when in {"pending", "after"}:
        assert "use green" in following.prompt
    else:
        assert "use green" not in following.prompt
    assert following.run.session_mode == ("resume" if when == "before" else "cold")
    if when == "reset":
        assert following.run.delta_start_seq == reset.seq + 1
        assert "first task" not in following.prompt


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
