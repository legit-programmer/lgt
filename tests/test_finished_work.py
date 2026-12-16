from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from lgt.gateway import create_app
from lgt.models import Agent, Channel, Run
from lgt.orchestrator import Orchestrator
from lgt.store import Store
from tests.support import ControlledFactory, eventually, settings
from tests.test_gateway import ThreadSafeStore, _with_peer


def workspace(store, tmp_path):
    factory = ControlledFactory()
    orch = Orchestrator(store, settings(tmp_path), factory, lambda *args: True, human_id="local")
    for name in ("alpha", "beta"):
        orch.put_agent(Agent(name, name, name, "fixture agent", "codex", "", "help"))
    channel = orch.create_channel("fixture", agent_ids=["alpha", "beta"], primary_agent_id="alpha")
    return orch, factory, channel.channel_id, store.get_agent("alpha").dm_channel_id


async def finish(store, runner, text="done", ok=True):
    runner.finish(text, ok)
    await eventually(lambda: store.get_run(runner.turn.run.run_id).status == ("completed" if ok else "failed"))


@pytest.mark.asyncio
async def test_finished_work_tracks_human_dispatch_not_agent_chain_and_persists(tmp_path):
    path = tmp_path / "db.sqlite"
    store = Store(path)
    orch, factory, cid, dm = workspace(store, tmp_path)
    await orch.start()
    try:
        assert orch.finished_work() == {"enabled": False, "items": []}
        await orch.patch_channel(cid, focus_mode=True)
        await orch.send_message(cid, "Fixture task")
        await eventually(lambda: len(factory.started) == 1)
        original = factory.started[0]
        original.emit("message", text="Please check <@beta:delegation> the fixture.")
        await eventually(lambda: len(factory.started) == 2)
        delegated = factory.started[1]
        await finish(store, original, "Final fixture reply")
        await finish(store, delegated, "<@alpha:delegation> Fixture check complete")
        await eventually(lambda: len(factory.started) == 3)
        await finish(store, factory.started[2], "Agent follow-up")
        assert orch.finished_work() == {"enabled": False, "items": []}

        enabled = orch.set_finished_work_enabled(True)
        assert enabled["enabled"]
        assert len(enabled["items"]) == 1
        first = enabled["items"][0]
        assert first["run_id"] == original.turn.run.run_id
        assert first["status"] == "completed" and first["has_reply"]
        assert store.get_event(cid, first["anchor_seq"]).payload["text"] == "Final fixture reply"

        subscription = orch.bus.subscribe({cid, dm}, 1000)
        await orch.send_message(dm, "Fixture failure")
        await eventually(lambda: len(factory.started) == 4)
        failed = factory.started[-1]
        # In-flight runs do not appear.
        assert orch.finished_work()["items"] == [first]
        await finish(store, failed, "", ok=False)
        items = orch.finished_work()["items"]
        assert [item["status"] for item in items] == ["failed", "completed"]
        failure = items[0]
        assert failure["channel_kind"] == "dm" and failure["agent_handle"] == "alpha"
        event = store.get_event(dm, failure["anchor_seq"])
        assert event.kind == "run_status" and event.payload["status"] == "failed"
        assert failure["ended_at"] == store.get_run(failure["run_id"]).ended_at

        # A read cursor is not a review, and reviewing does not move that cursor.
        await orch.mark_read(cid, store.get_channel(cid).next_seq - 1)
        assert orch.finished_work()["items"] == items
        before = store.channel_summary(dm, "local")["unread_count"]
        await orch.mark_finished_work_reviewed(failure["run_id"])
        await orch.mark_finished_work_reviewed(failure["run_id"])
        assert store.channel_summary(dm, "local")["unread_count"] == before
        assert orch.finished_work()["items"] == [first]
        frames = []
        while not subscription.queue.empty():
            frame = subscription.queue.get_nowait()
            if frame["type"] == "finished_work":
                frames.append(frame)
        assert {"type": "finished_work", "enabled": True, "items": items} in frames
        assert frames[-1] == {"type": "finished_work", "enabled": True, "items": [first]}
        assert {"type": "finished_work", **orch.finished_work()} in orch.snapshot_frames({cid, dm})

        orch.set_finished_work_enabled(False)
        assert orch.finished_work() == {"enabled": False, "items": []}
        orch.set_finished_work_enabled(True)
        assert orch.finished_work()["items"] == [first]
        await orch.patch_channel(cid, archived=True)
        assert orch.finished_work()["items"] == []
        await orch.unarchive_channel(cid)
        assert orch.finished_work()["items"] == [first]
    finally:
        await orch.close()
        store.close()

    store = Store(path)
    try:
        reopened = Orchestrator(store, settings(tmp_path), ControlledFactory(), lambda *args: True, human_id="local")
        assert reopened.finished_work() == {"enabled": True, "items": [first]}
        assert {"type": "finished_work", "enabled": True, "items": [first]} in reopened.snapshot_frames({cid, dm})
    finally:
        store.close()


def seed_run(store, cid, author, *, status="completed", skill=False, legacy=False, has_reply=True):
    if author != "local":
        root = store.append_event(cid, "message", "human", "local", {"text": "root"})
        message = store.append_event(cid, "message", "agent", author, {"text": "follow-up"}, chain_id=root.chain_id)
    else:
        message = store.append_event(cid, "message", "human", author, {
            "text": "fixture", **({"skill": {"skill_id": "fixture"}} if skill else {}),
        })
    run = Run(f"run-{message.id}", cid, "alpha", message.seq, message.seq, message.seq,
              "cold", "codex", ".", status=status)
    store.create_run(run)
    if not legacy:
        store.append_event(cid, "run_status", "system", "system",
                           {"status": "queued", "inbox_trigger_seq": message.seq if author == "local" and not skill else None},
                           run_id=run.run_id, chain_id=message.chain_id)
    if status in {"completed", "failed", "cancelled"}:
        reply = None
        if status == "completed" and has_reply:
            reply = store.append_event(cid, "message", "agent", "alpha", {"text": "fixture result"},
                                       run_id=run.run_id, chain_id=message.chain_id)
        store.append_event(cid, "run_status", "system", "system", {
            "status": status, **({} if legacy else {"final_seq": reply.seq if reply else None}),
        }, run_id=run.run_id, chain_id=message.chain_id)
    return run


def receive_inbox(socket):
    for _ in range(200):
        frame = socket.receive_json()
        if frame["type"] == "finished_work":
            return frame
    pytest.fail("no finished_work snapshot")


def test_http_and_websocket_review_contract_and_membership(tmp_path):
    store = ThreadSafeStore(tmp_path / "db.sqlite")
    # The shared test-only store predates this production Store attribute.
    store.default_checkpoint_mode = "deferred"
    orch, _, cid, dm = workspace(store, tmp_path)
    hidden = Channel("hidden", "channel", "Hidden fixture", str(tmp_path), False)
    store.create_channel(hidden, [("human", "other"), ("agent", "alpha")])
    visible = seed_run(store, cid, "local", legacy=True)
    failed = seed_run(store, dm, "local", status="failed")
    cancelled = seed_run(store, dm, "local", status="cancelled")
    empty = seed_run(store, cid, "local", has_reply=False)
    excluded = [
        seed_run(store, cid, "beta", legacy=True),
        seed_run(store, cid, "beta"),
        seed_run(store, cid, "local", skill=True),
        seed_run(store, cid, "local", status="running"),
        seed_run(store, hidden.channel_id, "local"),
    ]
    app = create_app(orch, manage_lifespan=False)
    with TestClient(_with_peer(app), base_url="http://127.0.0.1") as client:
        assert client.get("/finished-work").json() == {"enabled": False, "items": []}
        for body in ({}, {"enabled": "true"}, {"enabled": True, "extra": 1}):
            assert client.patch("/finished-work", json=body).status_code == 422
        assert client.post(f"/finished-work/{visible.run_id}/review").status_code == 400
        with client.websocket_connect("/ws") as socket:
            socket.send_json({"last_id": None})
            assert receive_inbox(socket) == {"type": "finished_work", "enabled": False, "items": []}
            enabled = client.patch("/finished-work", json={"enabled": True}).json()
            assert receive_inbox(socket) == {"type": "finished_work", **enabled}
            by_id = {item["run_id"]: item for item in enabled["items"]}
            assert set(by_id) == {visible.run_id, failed.run_id, cancelled.run_id, empty.run_id}
            assert by_id[visible.run_id]["has_reply"] is True
            assert by_id[empty.run_id]["anchor_seq"] == empty.trigger_seq
            for run in excluded:
                assert client.post(f"/finished-work/{run.run_id}/review").status_code == 404
            assert client.get("/finished-work").json() == enabled
            cursor = store.event_head()
        # Review while disconnected, then reconnect twice with the same cursor.
        remaining = client.post(f"/finished-work/{visible.run_id}/review").json()
        assert visible.run_id not in {item["run_id"] for item in remaining["items"]}
        assert client.post(f"/finished-work/{visible.run_id}/review").json() == remaining
        for _ in range(2):
            with client.websocket_connect("/ws") as socket:
                socket.send_json({"last_id": cursor})
                assert receive_inbox(socket) == {"type": "finished_work", **remaining}
    store.close()


@pytest.mark.asyncio
async def test_coalesced_dispatch_with_later_agent_trigger_is_one_human_run(tmp_path):
    store = Store(tmp_path / "mixed.db")
    orch, factory, cid, _ = workspace(store, tmp_path)
    await orch.start()
    orch.set_finished_work_enabled(True)
    try:
        await orch.send_message(cid, "First task")
        await eventually(lambda: len(factory.started) == 1)
        # Hold the original agent busy so two direct deliveries coalesce.
        await orch.send_message(cid, "Second task")
        await orch.send_message(cid, "Third task")
        # Model an agent-originated result ping delivered to the same task owner.
        root = store.get_event(cid, 1)
        event = store.append_event(cid, "message", "agent", "beta", {"text": "Fixture ping"},
                                   chain_id=root.chain_id)
        store.enqueue(cid, event.seq, "alpha", state="awaiting_agent", task_owner_id="alpha")
        await finish(store, factory.started[0], "First reply")
        await eventually(lambda: len(factory.started) == 2)
        mixed = factory.started[-1]
        assert mixed.turn.run.trigger_seq == event.seq
        assert len(mixed.turn.delivery_seqs) == 3
        await finish(store, mixed, "Combined reply")
        items = orch.finished_work()["items"]
        assert len(items) == 2
        assert items[0]["run_id"] == mixed.turn.run.run_id
        assert store.get_event(cid, items[0]["anchor_seq"]).payload["text"] == "Combined reply"
    finally:
        await orch.close()
        store.close()
