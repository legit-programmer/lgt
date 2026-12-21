from __future__ import annotations

import asyncio
import socket
from contextlib import closing

import httpx
import pytest
import uvicorn

from lgt.gateway import create_app
from lgt.models import Agent, WorkspaceError
from lgt.orchestrator import Orchestrator
from lgt.store import Store
from tests.support import ControlledFactory, eventually, settings


@pytest.fixture
async def retirement_gateway(tmp_path):
    factory = ControlledFactory()
    with closing(Store(tmp_path / "workspace.sqlite")) as store, socket.socket() as listener:
        orch = Orchestrator(store, settings(tmp_path / "data"), factory, lambda *args: True, human_id="local")
        for name in ("alpha", "beta"):
            orch.put_agent(Agent(name, name, name.title(), "test agent", "codex", "", "help"))
        listener.bind(("127.0.0.1", 0))
        url = f"http://127.0.0.1:{listener.getsockname()[1]}"
        server = uvicorn.Server(uvicorn.Config(create_app(orch), log_level="error", ws="none"))
        task = asyncio.create_task(server.serve(sockets=[listener]))
        try:
            await eventually(lambda: server.started)
            async with httpx.AsyncClient(base_url=url, trust_env=False) as client:
                yield client, store, factory
        finally:
            server.should_exit = True
            await task


@pytest.mark.parametrize("archived_first", [True, False], ids=["archived-first", "active-first"])
@pytest.mark.parametrize("interrupted", [False, True], ids=["normal", "retried"])
async def test_retirement_cleans_up_archived_memberships(retirement_gateway, monkeypatch, archived_first, interrupted):
    client, store, factory = retirement_gateway

    async def request(method, path, expected=200, **kwargs):
        response = await client.request(method, path, **kwargs)
        assert response.status_code == expected, response.text
        return response.json()

    channel_names = ("Archived", "Active") if archived_first else ("Active", "Archived")
    paths = {}
    for name in channel_names:
        channel = await request("POST", "/channels", 201, json={
            "name": name, "agent_ids": ["alpha", "beta"], "primary_agent_id": "alpha",
        })
        paths[name] = f"/channels/{channel['channel_id']}"
    assert [c.name for c in store.list_channels("local") if c.kind == "channel"] == list(channel_names)
    archived, active = paths["Archived"], paths["Active"]
    dm = f"/channels/{store.get_agent('alpha').dm_channel_id}"

    await request("POST", archived + "/messages", 201, json={"text": "Write a short greeting"})
    await eventually(lambda: len(factory.started) == 1)
    prior_runner = factory.started[0]
    prior_runner.finish("Hello from Alpha")
    await eventually(lambda: store.get_run(prior_runner.turn.run.run_id).status == "completed")
    archived_at = (await request("POST", archived + "/archive"))["archived_at"]
    archived_events = await request("GET", archived + "/events")
    archived_runs = await request("GET", archived + "/runs")
    assert any(e["payload"].get("text") == "Hello from Alpha" for e in archived_events)
    await request("DELETE", archived + "/members/alpha", 400)
    await request("POST", archived + "/members", 400, json={"agent_id": "alpha"})

    queued_messages = {}
    for count, path in enumerate((active, dm), start=2):
        await request("POST", path + "/messages", 201, json={"text": "Draft a note"})
        await eventually(lambda: len(factory.started) == count)
        queued = await request("POST", path + "/messages", 201, json={"text": "Draft another note"})
        queued_messages[path] = queued
        [delivery] = await request("GET", path + "/queue")
        assert (delivery["agent_id"], delivery["event_seq"]) == ("alpha", queued["seq"])

    if interrupted:
        remove_member = store.remove_member

        def interrupt_removal(channel_id, kind, member_id):
            if archived == f"/channels/{channel_id}":
                raise WorkspaceError("simulated interruption during membership cleanup")
            remove_member(channel_id, kind, member_id)

        with monkeypatch.context() as patch:
            patch.setattr(store, "remove_member", interrupt_removal)
            error = await request("POST", "/agents/alpha/retire", 400)
        assert "simulated interruption" in error["error"]["message"]
        original_retired_at = (await request("GET", "/agents/alpha"))["retired_at"]
        assert original_retired_at
        if archived_first:
            assert await request("GET", active + "/queue")
        else:
            assert await request("GET", active + "/queue") == []
        retired, concurrent_retirement = await asyncio.gather(
            request("POST", "/agents/alpha/retire"), request("DELETE", "/agents/alpha"),
        )
        assert retired["retired_at"] == original_retired_at
        assert concurrent_retirement == retired
    else:
        retired = await request("POST", "/agents/alpha/retire")
        assert retired["retired_at"]
    event_head = store.event_head()
    assert await request("DELETE", "/agents/alpha") == retired
    assert store.event_head() == event_head
    assert [agent["agent_id"] for agent in await request("GET", "/agents")] == ["beta"]
    assert [runner.cancelled for runner in factory.started] == [False, True, True]

    channels = {f"/channels/{c['channel_id']}": c for c in await request("GET", "/channels")}
    assert channels[archived]["archived_at"] == archived_at
    assert channels[active]["archived_at"] is None
    assert channels[active]["routing_mode"] == "unassigned"
    assert channels[dm]["archived_at"]
    await request("POST", dm + "/unarchive", 400)
    for path in (active, archived):
        members = await request("GET", path + "/members")
        assert {m["member_id"] for m in members} == {"local", "beta"}
        [removed] = [e for e in await request("GET", path + "/events") if e["kind"] == "member_removed"]
        assert removed["payload"]["agent_id"] == "alpha"
    assert {m["member_id"] for m in await request("GET", dm + "/members")} == {"local", "alpha"}
    assert await request("GET", archived + "/runs") == archived_runs
    assert (await request("GET", archived + "/events"))[:len(archived_events)] == archived_events
    for path, queued in queued_messages.items():
        assert await request("GET", path + "/queue") == []
        [run] = await request("GET", path + "/runs")
        assert (run["agent_id"], run["status"]) == ("alpha", "cancelled")
        [delivery] = [q for q in store.queue(run["channel_id"]) if q.event_seq == queued["seq"]]
        assert delivery.state == "cancelled"
        history = await request("GET", path + "/events")
        [message] = [e for e in history if e["seq"] == queued["seq"]]
        assert message["payload"]["text"] == queued["payload"]["text"]
        if path == dm:
            [archive] = [e for e in history if e["kind"] == "channel_changed"]
            assert archive["payload"]["archived_at"] == channels[dm]["archived_at"]
