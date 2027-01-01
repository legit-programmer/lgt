from __future__ import annotations

import asyncio
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from lgt.attachments import AttachmentTooLarge
from lgt.gateway import _event_payload
from lgt.models import Agent, Run, WorkspaceError
from lgt.orchestrator import Orchestrator
from lgt.run_errors import normalize_error
from lgt.store import Store
from tests.support import ControlledFactory, eventually, settings


@pytest.fixture
async def workspace(tmp_path):
    store = Store(tmp_path / "workspace.sqlite")
    factory = ControlledFactory()
    orch = Orchestrator(store, settings(tmp_path), factory, lambda *args: True, human_id="local")
    for name in ("alpha", "beta"):
        orch.put_agent(Agent(name, name, name.title(), f"{name} specialist", "codex", "", "help"))
    channel = orch.create_channel("general", agent_ids=["alpha"], primary_agent_id="alpha")
    channel = store.patch_channel(channel.channel_id, focus_mode=True)
    await orch.start()
    try:
        yield orch, store, factory, channel
    finally:
        await orch.close()
        store.close()


def frames(subscription):
    collected = []
    while not subscription.queue.empty():
        collected.append(subscription.queue.get_nowait())
    return collected


@pytest.mark.asyncio
async def test_agent_identity_auto_dm_and_retirement_stop_future_deliveries(workspace):
    orch, store, factory, channel = workspace
    original = store.get_agent("alpha")
    assert original.dm_channel_id and store.get_channel(original.dm_channel_id).kind == "dm"
    assert original.avatar["seed"] == "alpha"
    assert (original.hue, store.get_agent("beta").hue) == (0, 1)
    orch.put_agent(replace(original, name="Renamed", hue=7))
    renamed = store.get_agent("alpha")
    assert (renamed.avatar, renamed.hue, renamed.dm_channel_id) == (original.avatar, 0, original.dm_channel_id)
    await orch.send_message(channel.channel_id, "work", ["alpha"])
    await eventually(lambda: len(factory.started) == 1)
    await orch.send_message(channel.channel_id, "later", ["alpha"])
    retired = await orch.retire_agent("alpha")
    assert retired.retired_at
    assert factory.started[0].cancelled and len(factory.started) == 1
    assert [agent.agent_id for agent in store.list_agents()] == ["beta"]
    assert store.get_channel(original.dm_channel_id).archived_at
    assert not orch.queue_items(channel.channel_id)
    with pytest.raises(WorkspaceError, match="retired"):
        orch.add_member(channel.channel_id, "alpha")
    with pytest.raises(WorkspaceError, match="retired"):
        await orch.unarchive_channel(original.dm_channel_id)


@pytest.mark.asyncio
async def test_unsupported_resume_and_failed_agent_creation_leave_consistent_state(workspace):
    orch, store, factory, channel = workspace
    await orch.send_message(channel.channel_id, "first", ["alpha"])
    await eventually(lambda: len(factory.started) == 1)
    factory.started[0].finish()
    await eventually(lambda: not store.list_runs(channel.channel_id, active_only=True))
    catalog = next(item for item in orch.harness_registry._catalog if item["harness"] == "codex")
    catalog["capabilities"]["resume"] = False
    assert orch.context_stats(channel.channel_id)["mode"] == "cold"
    await orch.send_message(channel.channel_id, "second", ["alpha"])
    await eventually(lambda: len(factory.started) == 2)
    assert factory.started[1].turn.run.session_mode == "cold"
    subscription = orch.bus.subscribe({channel.channel_id}, 1000)
    original = store.set_agent_dm_channel
    def fail_dm(*args):
        raise RuntimeError("failed midway")
    store.set_agent_dm_channel = fail_dm
    with pytest.raises(RuntimeError, match="midway"):
        orch.put_agent(Agent("new", "new", "New", "helper", "codex", "", "help"))
    store.set_agent_dm_channel = original
    with pytest.raises(KeyError):
        store.get_agent("new")
    assert frames(subscription) == []
    orch.bus.unsubscribe(subscription)


@pytest.mark.asyncio
async def test_dispatch_records_mentions_and_primary(workspace):
    orch, store, factory, channel = workspace
    message = await orch.send_message(channel.channel_id, "work", ["alpha"])
    decision = next(event for event in store.events(channel.channel_id) if event.kind == "routing_decision")
    assert decision.payload == {"for_seqs": [message.seq], "agents": ["alpha"],
                                "method": "mention", "reason_code": "mention", "reason": "explicit mentions"}
    next_message = await orch.send_message(channel.channel_id, "need more expertise")
    result = [event for event in store.events(channel.channel_id) if event.kind == "routing_decision"][-1]
    assert result.payload["for_seqs"] == [next_message.seq]
    assert result.payload["agents"] == ["alpha"] and result.payload["method"] == "primary"
    assert "suggested_agents" not in result.payload


@pytest.mark.asyncio
async def test_live_status_usage_context_and_cross_window_read_state(workspace):
    orch, store, factory, channel = workspace
    first = orch.bus.subscribe({channel.channel_id}, 1000)
    second = orch.bus.subscribe({channel.channel_id}, 1000)
    await orch.send_message(channel.channel_id, "work", ["alpha"])
    await eventually(lambda: len(factory.started) == 1)
    runner = factory.started[0]
    runner.emit("tool_call", tool_call_id="tool-1", tool="bash", label="Bash", summary="pnpm lint", input={})
    await eventually(lambda: orch.agent_statuses()[0]["activity"] is not None)
    assert orch.agent_statuses()[0]["state"] == "working"
    assert orch.agent_statuses()[0]["activity"]["summary"] == "pnpm lint"
    runner.emit("usage", tokens_in=100, tokens_out=20, tokens_cached_in=30, tokens_reasoning=5,
                tokens_total=120, context_tokens=800, model_context_window=200000)
    runner.emit("limits", primary={"usedPercent": 25, "resetsAt": 123}, planType="plus")
    runner.finish("done")
    await eventually(lambda: store.get_run(runner.turn.run.run_id).status == "completed")
    run = store.get_run(runner.turn.run.run_id)
    assert (run.tokens_in, run.tokens_out, run.tokens_cached_in, run.tokens_reasoning, run.tokens_total) == (100, 20, 30, 5, 120)
    assert "cost_usd" not in run.__dataclass_fields__
    context = orch.context_stats(channel.channel_id, "alpha")
    assert context["mode"] == "resume" and context["context_tokens"] == 800
    assert context["model_context_window"] == 200000 and context["messages_in_context"] == 2
    summary = store.channel_summary(channel.channel_id, "local")
    assert summary["unread_count"] == 1 and summary["preview"]["text_excerpt"] == "done"
    await orch.mark_read(channel.channel_id, store.get_channel(channel.channel_id).next_seq - 1)
    for subscription in (first, second):
        output = frames(subscription)
        assert any(frame["type"] == "agent_status" and frame["state"] == "working" for frame in output)
        assert any(frame["type"] == "usage" and frame.get("tokens_total") == 120 for frame in output)
        assert any(frame["type"] == "channel_summary" and frame["unread_count"] == 0 for frame in output)
    assert store.get_harness_limits("codex")["planType"] == "plus"
    await orch.new_context(channel.channel_id)
    reset = orch.context_stats(channel.channel_id)
    assert reset["mode"] == "cold" and reset["context_tokens"] is None and reset["messages_in_context"] == 0
    orch.bus.unsubscribe(first)
    orch.bus.unsubscribe(second)


@pytest.mark.asyncio
async def test_run_failure_has_server_written_text_and_structured_error(workspace):
    orch, store, factory, channel = workspace
    await orch.send_message(channel.channel_id, "work", ["alpha"])
    await eventually(lambda: len(factory.started) == 1)
    runner = factory.started[0]
    runner.emit("run_finished", ok=False, error={"code": "oom", "message": "out of memory"}, exit_code=137)
    await eventually(lambda: store.get_run(runner.turn.run.run_id).status == "failed")
    run = store.get_run(runner.turn.run.run_id)
    terminal = [event for event in store.events(channel.channel_id) if event.kind == "run_status"][-1]
    assert terminal.payload["agent_id"] == "alpha"
    assert terminal.payload["started_at"] and terminal.payload["ended_at"] and run.duration_ms >= 0
    assert terminal.payload["error"]["code"] == "oom" and terminal.payload["error"]["exit_code"] == 137
    assert terminal.payload["text"].startswith("codex exited 137 (out of memory) after")
    assert orch.agent_statuses()[0]["last_failure"]["run_id"] == run.run_id
    assert normalize_error("terminated", 137)["code"] == "harness"
    assert normalize_error({"message": "Process failed", "exit_code": None}, 42)["exit_code"] == 42


@pytest.mark.asyncio
async def test_legacy_lifecycle_is_upgraded_without_editing_the_event_log(workspace):
    orch, store, _, channel = workspace
    trigger = store.append_event(channel.channel_id, "message", "human", "local", {"text": "old request"})
    store.create_run(Run("legacy", channel.channel_id, "alpha", trigger.seq, 1, trigger.seq, "cold", "codex",
                         channel.cwd, status="failed", error="timed out", exit_code=1,
                         started_at="2026-10-01T00:00:00+00:00", ended_at="2026-10-01T00:00:05+00:00"))
    event = store.append_event(channel.channel_id, "run_status", "system", "system",
                               {"run_id": "legacy", "status": "failed", "error": "timed out"},
                               run_id="legacy", chain_id=trigger.chain_id)
    response = _event_payload(event, store)["payload"]
    assert response["agent_id"] == "alpha" and response["duration_ms"] == 5000
    assert response["error"]["code"] == "timeout"
    assert "after 5s" in response["text"]
    assert store.get_event(channel.channel_id, event.seq).payload["error"] == "timed out"


async def chunks(value):
    yield value


@pytest.mark.asyncio
async def test_concurrent_upload_quota_and_retention_keep_sent_files(workspace):
    orch, store, _, channel = workspace
    orch.settings = replace(orch.settings, attachment_channel_quota_bytes=5)
    results = await asyncio.gather(
        orch.create_attachment(channel.channel_id, "first.txt", "text/plain", chunks(b"abc")),
        orch.create_attachment(channel.channel_id, "second.txt", "text/plain", chunks(b"def")),
        return_exceptions=True,
    )
    assert sum(isinstance(result, AttachmentTooLarge) for result in results) == 1
    sent = next(result for result in results if not isinstance(result, BaseException))
    await orch.send_message(channel.channel_id, "keep", ["alpha"], [sent.attachment_id])
    unsent = await orch.create_attachment(channel.channel_id, "stale.txt", "text/plain", chunks(b"xy"))
    yesterday = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
    store.conn.execute("UPDATE attachments SET created_at=? WHERE attachment_id=?", (yesterday, unsent.attachment_id))
    assert orch.cleanup_attachments() == 1
    assert not Path(unsent.path).exists() and Path(sent.path).exists()
    assert store.attachment_channel_bytes(channel.channel_id) == 3


@pytest.mark.asyncio
@pytest.mark.parametrize("meanwhile", ["nothing", "archived", "quota used"])
async def test_stalled_upload_does_not_hold_up_its_channel(workspace, meanwhile):
    orch, store, factory, channel = workspace
    orch.settings = replace(orch.settings, attachment_channel_quota_bytes=5)
    arriving, rest = asyncio.Event(), asyncio.Event()

    async def stalled():
        yield b"ab"
        arriving.set()
        await rest.wait()
        yield b"cd"

    upload = asyncio.create_task(orch.create_attachment(channel.channel_id, "photo.png", "image/png", stalled()))
    await arriving.wait()
    try:
        # Messages, agent output and stopping all go through the channel's mailbox.
        async with asyncio.timeout(3):
            await orch.send_message(channel.channel_id, "start", ["alpha"])
            await eventually(lambda: len(factory.started) == 1)
            factory.started[0].emit("message", text="working")
            await orch.cancel_run(factory.started[0].turn.run.run_id)
            if meanwhile == "archived":
                await orch.patch_channel(channel.channel_id, archived=True)
            elif meanwhile == "quota used":
                await orch.create_attachment(channel.channel_id, "other.txt", "text/plain", chunks(b"xyz"))
    finally:
        rest.set()
        result, = await asyncio.gather(upload, return_exceptions=True)
    folders = list(orch.settings.attachment_dir.iterdir())
    if meanwhile == "nothing":
        assert result.size_bytes == 4 and Path(result.path).read_bytes() == b"abcd"
        assert store.get_attachment(result.attachment_id) == result
    else:
        assert isinstance(result, AttachmentTooLarge if meanwhile == "quota used" else WorkspaceError)
        assert len(folders) == (1 if meanwhile == "quota used" else 0)


@pytest.mark.asyncio
async def test_bootstrap_is_atomic_and_commands_are_server_owned(workspace):
    orch, store, _, channel = workspace
    catalog = next(item for item in orch.harness_registry._catalog if item["harness"] == "codex")
    catalog["models"] = [{"id": "fixture", "label": "Fixture", "description": "Test", "default": True}]
    subscription = orch.bus.subscribe({channel.channel_id}, 1000)
    before = len(store.list_agents())
    Path(channel.cwd, "coder").mkdir(parents=True, exist_ok=True)
    with pytest.raises(WorkspaceError, match="unavailable"):
        await orch.bootstrap(["coder", "missing"], channel.cwd, "coder")
    original = store.set_agent_dm_channel
    def fail_dm(*args):
        raise RuntimeError("failed midway")
    store.set_agent_dm_channel = fail_dm
    with pytest.raises(RuntimeError, match="midway"):
        await orch.bootstrap(["coder", "docs"], channel.cwd, "coder")
    store.set_agent_dm_channel = original
    assert len(store.list_agents()) == before and frames(subscription) == []
    result = await orch.bootstrap(["coder", "docs"], channel.cwd, "coder")
    assert result["channel"]["name"] == "general" and len(result["agents"]) == 2
    assert all(agent["dm_channel_id"] for agent in result["agents"])
    assert any(frame["type"] == "agent" for frame in frames(subscription))
    target = orch.settings.data_dir / "different directory"
    target.mkdir()
    cwd_event = await orch.send_message(channel.channel_id, f"/cwd {target}")
    assert cwd_event.kind == "cwd_changed" and store.get_channel(channel.channel_id).cwd == str(target)
    assert (await orch.send_message(channel.channel_id, "/new")).kind == "context_reset"
    assert (await orch.send_message(channel.channel_id, "/cancel")).payload["code"] == "cancel"
    profile = await orch.update_profile("Local user")
    assert profile == store.get_human_profile("local")
    assert any(frame["type"] == "me" and frame["display_name"] == "Local user" for frame in frames(subscription))
    orch.bus.unsubscribe(subscription)


@pytest.mark.asyncio
async def test_refresh_limits_stores_and_publishes_each_harness_snapshot(tmp_path):
    class Registry:
        async def fetch_limits(self):
            return {"claude": {"primary": {"used_percent": 7}}}

        def list(self):
            return []

    store = Store(tmp_path / "workspace.sqlite")
    orch = Orchestrator(store, settings(tmp_path), lambda *_: None, lambda *_: True,
                        human_id="local", harness_registry=Registry())
    subscription = orch.bus.subscribe(set(), 1000)
    await orch.refresh_limits()
    assert store.get_harness_limits("claude") == {"primary": {"used_percent": 7}}
    assert any(frame.get("type") == "harness_limits" and frame["harness"] == "claude"
               for frame in frames(subscription))


@pytest.mark.asyncio
async def test_finished_agent_is_done_or_needs_you_until_its_reply_is_read(workspace):
    orch, store, factory, channel = workspace

    def status():
        return next(item for item in orch.agent_statuses() if item["agent_id"] == "alpha")

    def state():
        return status()["state"]

    async def reply(text):
        count = len(factory.started)
        await orch.send_message(channel.channel_id, "work", ["alpha"])
        await eventually(lambda: len(factory.started) == count + 1)
        runner = factory.started[-1]
        runner.emit("message", text=text)
        runner.emit("run_finished", ok=True)
        await eventually(lambda: store.get_run(runner.turn.run.run_id).status == "completed")

    subscription = orch.bus.subscribe({channel.channel_id}, 1000)
    await reply("The tiles load offline now.")
    assert state() == "done"
    await orch.mark_read(channel.channel_id, store.get_channel(channel.channel_id).next_seq - 1)
    assert state() == "idle"
    sent = [frame["state"] for frame in frames(subscription)
            if frame["type"] == "agent_status" and frame["agent_id"] == "alpha"]
    assert "done" in sent and sent[-1] == "idle"
    orch.bus.unsubscribe(subscription)
    await reply("Two levels are too big.\n\nShould I drop **level 15** or compress them?")
    assert state() == "needs_you"
    asked = status()["question"]
    assert asked == {"run_id": factory.started[-1].turn.run.run_id, "channel_id": channel.channel_id,
                     "seq": store.get_channel(channel.channel_id).next_seq - 2,
                     "text": "Should I drop **level 15** or compress them?"}
    assert store.get_event(channel.channel_id, asked["seq"]).kind == "message"
    # Other work hides the state, but not the question that still waits.
    count = len(factory.started)
    await orch.send_message(channel.channel_id, "meanwhile", ["alpha"])
    await eventually(lambda: state() == "working" and len(factory.started) > count)
    assert status()["question"] == asked
    factory.started[-1].emit("message", text="Nothing else to do.")
    factory.started[-1].emit("run_finished", ok=True)
    await eventually(lambda: state() == "done")
    # A question that is only quoted or in code isn't one for the person.
    await reply("Fixed the prompt:\n\n```\nReady?\n```")
    assert state() == "done" and status()["question"] is None
