from __future__ import annotations

from types import SimpleNamespace as NS
import asyncio
from dataclasses import replace
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from lgt.codex_adapter import CodexAppServerRunner
from lgt.models import Agent, Channel, Run, Session, Turn


@pytest.fixture(autouse=True)
def fake_local_binary(monkeypatch):
    # Fake clients never launch it; SDK integration tests supply their own host.
    monkeypatch.setattr("lgt.codex_adapter.resolve_codex_binary", lambda _: sys.executable)


def sample_turn(tmp_path, *, resume=False):
    cwd = str(tmp_path)
    agent = Agent("a", "codex", "Codex", "helper", "codex", "gpt-test", "Be concise.")
    channel = Channel("c", "channel", "work", cwd, False)
    run = Run("r", "c", "a", 1, 1, 1, "resume" if resume else "cold", "codex", cwd)
    session = Session("a", "c", "codex", "thread-1", cwd, 0, "fingerprint", "clean") if resume else None
    return Turn(run, agent, channel, "say hello", session)


def note(method, **payload):
    return NS(method=method, payload=NS(**payload))


class FakeHandle:
    def __init__(self, notes):
        self.notes = notes
        self.interrupted = False

    async def stream(self):
        for event in self.notes:
            yield event

    async def interrupt(self):
        self.interrupted = True


class FakeThread:
    id = "thread-1"

    def __init__(self, handle):
        self.handle = handle
        self.turn_kwargs = None

    async def turn(self, prompt, **kwargs):
        self.turn_kwargs = (prompt, kwargs)
        return self.handle


class FakeClient:
    def __init__(self, handle):
        self.thread = FakeThread(handle)
        self.call = None
        self.closed = False

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        self.closed = True

    async def thread_start(self, **kwargs):
        self.call = ("start", kwargs)
        return self.thread

    async def thread_resume(self, thread_id, **kwargs):
        self.call = ("resume", thread_id, kwargs)
        return self.thread


@pytest.mark.asyncio
async def test_normalizes_stream_and_caps_tool_output(tmp_path):
    notes = [
        note("turn/started", turn=NS(id="t", status="inProgress")),
        note("item/agentMessage/delta", delta="Hi"),
        note("item/started", item={"id": "tool-1", "type": "commandExecution", "command": "echo"}),
        note("item/completed", item={"id": "tool-1", "type": "commandExecution", "aggregatedOutput": "hélö", "status": "completed"}),
        note("item/completed", item={"id": "msg-1", "type": "agentMessage", "text": "Hi there"}),
        note("thread/tokenUsage/updated", token_usage=NS(
            last=NS(input_tokens=7, output_tokens=9), total=NS(input_tokens=100, output_tokens=60),
        )),
        note("thread/tokenUsage/updated", token_usage=NS(
            last=NS(input_tokens=11, output_tokens=15), total=NS(input_tokens=104, output_tokens=66),
        )),
        note("thread/tokenUsage/updated", token_usage=NS(
            last=NS(input_tokens=11, output_tokens=15), total=NS(input_tokens=104, output_tokens=66),
        )),
        note("turn/completed", turn=NS(id="t", status="completed")),
    ]
    client = FakeClient(FakeHandle(notes))
    runner = CodexAppServerRunner(
        tool_output_cap=3, line_limit=1000, cancel_grace_seconds=0.1,
        log_dir=tmp_path, client_factory=lambda _: client,
    )
    events = [e async for e in runner.start(sample_turn(tmp_path))]
    assert [e.kind for e in events] == [
        "run_started", "text_delta", "tool_call", "tool_result", "message", "usage", "usage", "usage", "run_finished",
    ]
    assert events[3].data["tool_call_id"] == "tool-1"
    assert events[3].data["output"] == "hé"
    assert events[3].data["bytes"] == 6
    assert events[3].data["lines"] == 1
    assert events[3].data["truncated"] is True
    assert events[3].data["is_error"] is False
    assert events[5].data["tokens_in"] == 7
    assert events[6].data["tokens_in"] == 4
    assert events[7].data["tokens_in"] == events[7].data["tokens_out"] == 0
    assert events[-1].data["ok"] is True
    assert client.call[0] == "start"
    assert "home base" in client.call[1]["developer_instructions"]
    assert client.closed


@pytest.mark.asyncio
async def test_nested_context_usage_and_rate_limit_snapshot(tmp_path):
    tokens = NS(input_tokens=12, output_tokens=4, cached_input_tokens=3,
                cache_write_input_tokens=2, reasoning_output_tokens=1, total_tokens=16)
    client = FakeClient(FakeHandle([
        note("thread/tokenUsage/updated", token_usage=NS(last=tokens, total=tokens,
                                                        model_context_window=128000)),
        note("account/rateLimits/updated", rate_limits={"planType": "pro", "primary": {"usedPercent": 31}}),
        note("turn/completed", turn=NS(id="t", status="completed")),
    ]))
    runner = CodexAppServerRunner(tool_output_cap=100, line_limit=1000,
                                  cancel_grace_seconds=.1, log_dir=tmp_path,
                                  client_factory=lambda _: client)
    events = [e async for e in runner.start(sample_turn(tmp_path))]
    report = next(e.data for e in events if e.kind == "usage")
    assert report["tokens_cached_in"] == 3
    assert report["tokens_cache_creation"] == 2
    assert report["tokens_reasoning"] == 1
    assert report["tokens_total"] == 16
    assert report["context_tokens"] == 16
    assert report["model_context_window"] == 128000
    assert next(e for e in events if e.kind == "limits").data["snapshot"]["planType"] == "pro"


@pytest.mark.asyncio
async def test_message_phases_distinguish_commentary_from_final_reply(tmp_path):
    client = FakeClient(FakeHandle([
        note("item/completed", item={"type": "agentMessage", "text": "Working", "phase": "commentary"}),
        note("item/completed", item={"type": "agentMessage", "text": "Done", "phase": "final_answer"}),
        note("turn/completed", turn=NS(id="t", status="completed")),
    ]))
    runner = CodexAppServerRunner(tool_output_cap=100, line_limit=1000,
                                  cancel_grace_seconds=.1, log_dir=tmp_path, client_factory=lambda _: client)
    events = [e async for e in runner.start(sample_turn(tmp_path))]
    assert [e.data for e in events if e.kind == "message"] == [
        {"text": "Working", "phase": "commentary"}, {"text": "Done", "phase": "final_answer"},
    ]


@pytest.mark.asyncio
async def test_global_rate_limit_notification_is_streamed_before_terminal(tmp_path):
    class GlobalClient(FakeClient):
        def __init__(self, handle):
            super().__init__(handle)
            self._queue = asyncio.Queue()
            self._queue.put_nowait(note("account/rateLimits/updated", rate_limits={"planType": "pro"}))
            self._client = NS(next_notification=self._queue.get)

    client = GlobalClient(FakeHandle([note("turn/completed", turn=NS(id="t", status="completed"))]))
    runner = CodexAppServerRunner(tool_output_cap=100, line_limit=1000,
                                  cancel_grace_seconds=.1, log_dir=tmp_path,
                                  client_factory=lambda _: client)
    events = [e async for e in runner.start(sample_turn(tmp_path))]
    assert [e.kind for e in events].index("limits") < [e.kind for e in events].index("run_finished")


@pytest.mark.asyncio
async def test_resume_uses_saved_thread_and_bypasses_approvals(tmp_path):
    from openai_codex import ApprovalMode, Sandbox

    client = FakeClient(FakeHandle([note("turn/completed", turn=NS(id="t", status="completed"))]))
    runner = CodexAppServerRunner(
        tool_output_cap=100, line_limit=1000, cancel_grace_seconds=0.1,
        log_dir=tmp_path, client_factory=lambda _: client,
    )
    events = [e async for e in runner.start(sample_turn(tmp_path, resume=True))]
    assert client.call[0:2] == ("resume", "thread-1")
    assert client.call[2]["include_turns"] is False
    assert client.call[2]["approval_mode"] == ApprovalMode.deny_all
    assert client.call[2]["sandbox"] == Sandbox.full_access
    assert client.thread.turn_kwargs[1]["approval_mode"] == ApprovalMode.deny_all
    assert client.thread.turn_kwargs[1]["sandbox"] == Sandbox.full_access
    assert events[-1].data["ok"] is True


@pytest.mark.asyncio
async def test_missing_completion_is_failed(tmp_path):
    client = FakeClient(FakeHandle([note("item/agentMessage/delta", delta="partial")]))
    runner = CodexAppServerRunner(
        tool_output_cap=100, line_limit=1000, cancel_grace_seconds=0.1,
        log_dir=tmp_path, client_factory=lambda _: client,
    )
    events = [e async for e in runner.start(sample_turn(tmp_path))]
    assert events[-1].kind == "run_finished"
    assert events[-1].data["ok"] is False


@pytest.mark.asyncio
async def test_completed_only_tool_keeps_output_out_of_call_input(tmp_path):
    output = "é" * 1000
    client = FakeClient(FakeHandle([
        note("item/completed", item={
            "id": "tool-1", "type": "commandExecution", "command": "echo",
            "aggregatedOutput": output, "status": "completed", "exitCode": 0,
        }),
        note("turn/completed", turn=NS(id="t", status="completed")),
    ]))
    runner = CodexAppServerRunner(
        tool_output_cap=11, line_limit=10000, cancel_grace_seconds=0.1,
        log_dir=tmp_path, client_factory=lambda _: client,
    )
    events = [e async for e in runner.start(sample_turn(tmp_path))]
    call = next(e for e in events if e.kind == "tool_call")
    result = next(e for e in events if e.kind == "tool_result")
    assert call.data["input"] == {"id": "tool-1", "type": "commandExecution", "command": "echo"}
    assert result.data["bytes"] == 2000
    assert result.data["output"] == "é" * 5


@pytest.mark.asyncio
async def test_startup_timeout_fails_run(tmp_path):
    class SlowClient(FakeClient):
        async def __aenter__(self):
            await asyncio.sleep(10)
            return self

    client = SlowClient(FakeHandle([]))
    runner = CodexAppServerRunner(
        tool_output_cap=100, line_limit=1000, cancel_grace_seconds=0.1,
        startup_timeout_seconds=0.02, log_dir=tmp_path,
        client_factory=lambda _: client,
    )
    events = [e async for e in runner.start(sample_turn(tmp_path))]
    assert events[-1].data["ok"] is False
    assert "startup request timed out" in events[-1].data["error"]["message"]
    assert client.closed


@pytest.mark.asyncio
async def test_turn_setup_failure_keeps_thread_identity_for_dirty_session(tmp_path):
    client = FakeClient(FakeHandle([]))

    async def fail_turn(*args, **kwargs):
        raise RuntimeError("turn setup failed after resume")

    client.thread.turn = fail_turn
    runner = CodexAppServerRunner(
        tool_output_cap=100, line_limit=1000, cancel_grace_seconds=0.1,
        log_dir=tmp_path, client_factory=lambda _: client,
    )
    events = [e async for e in runner.start(sample_turn(tmp_path, resume=True))]
    assert events[0].kind == "run_started"
    assert events[0].data["harness_session_id"] == "thread-1"
    assert events[-1].data["ok"] is False
    assert client.closed


@pytest.mark.asyncio
@pytest.mark.parametrize("resume", [False, True])
async def test_real_sdk_fixture_through_bounded_host(tmp_path, monkeypatch, resume):
    from lgt import sdk_host

    fixture = Path(__file__).with_name("fake_codex_sdk_server.py")
    trace = tmp_path / "requests.jsonl"
    log = tmp_path / "fixture.stderr.log"
    monkeypatch.setenv("CODEX_FAKE_TRACE", str(trace))
    monkeypatch.setenv("PYTHONIOENCODING", "utf-8")
    runner = CodexAppServerRunner(
        tool_output_cap=100, line_limit=1024 * 1024, cancel_grace_seconds=0.2,
        log_dir=tmp_path,
        launch_args_override=(
            sys.executable, str(Path(sdk_host.__file__)),
            "--log", str(log), "--line-limit", str(1024 * 1024),
            "--", sys.executable, str(fixture),
        ),
    )
    events = [event async for event in runner.start(sample_turn(tmp_path, resume=resume))]
    assert events[-1].data["ok"] is True, events[-1].data
    assert any(event.kind == "process_started" for event in events)
    assert any(event.kind == "text_delta" and event.data["text"] == "Hello" for event in events)
    assert any(event.kind == "message" and event.data["text"] == "Hello from SDK" for event in events)
    assert any(event.kind == "usage" and event.data["tokens_in"] == 7 for event in events)
    requests = [json.loads(line) for line in trace.read_text(encoding="utf-8").splitlines()]
    method = "thread/resume" if resume else "thread/start"
    thread_request = next(request for request in requests if request.get("method") == method)
    if resume:
        assert thread_request["params"]["excludeTurns"] is True
    assert thread_request["params"]["approvalPolicy"] == "never"
    assert thread_request["params"]["sandbox"] == "danger-full-access"
    assert log.stat().st_size > 65536


@pytest.mark.asyncio
async def test_sdk_interrupt_marks_cancelled(tmp_path, monkeypatch):
    from lgt import sdk_host

    fixture = Path(__file__).with_name("fake_codex_sdk_server.py")
    monkeypatch.setenv("CODEX_FAKE_TRACE", str(tmp_path / "requests.jsonl"))
    runner = CodexAppServerRunner(
        tool_output_cap=100, line_limit=1024 * 1024, cancel_grace_seconds=1,
        log_dir=tmp_path,
        launch_args_override=(
            sys.executable, str(Path(sdk_host.__file__)),
            "--log", str(tmp_path / "stderr.log"), "--line-limit", str(1024 * 1024),
            "--", sys.executable, str(fixture),
        ),
    )
    turn = replace(sample_turn(tmp_path), prompt="hold")
    ready = asyncio.Event()
    events = []

    async def collect():
        async for event in runner.start(turn):
            events.append(event)
            if event.kind == "run_started":
                ready.set()

    task = asyncio.create_task(collect())
    await asyncio.wait_for(ready.wait(), 5)
    await runner.cancel("user")
    await asyncio.wait_for(task, 5)
    assert events[-1].data["cancelled"] is True
    assert events[-1].data["ok"] is False


@pytest.mark.asyncio
@pytest.mark.parametrize("prompt", ["screenshot", "imagegen"])
async def test_sdk_host_spools_image_lines_into_tool_images(tmp_path, monkeypatch, prompt):
    from lgt import sdk_host

    fixture = Path(__file__).with_name("fake_codex_sdk_server.py")
    monkeypatch.setenv("CODEX_FAKE_TRACE", str(tmp_path / "requests.jsonl"))
    turn = replace(sample_turn(tmp_path), prompt=prompt)
    runner = CodexAppServerRunner(
        tool_output_cap=1000, line_limit=4096, cancel_grace_seconds=0.2,
        log_dir=tmp_path, image_max_bytes=100_000,
    )
    spool = runner._spool_dir(turn.run.run_id)
    runner.launch_args_override = (
        sys.executable, str(Path(sdk_host.__file__)),
        "--log", str(tmp_path / "stderr.log"), "--line-limit", "4096",
        "--spool-limit", str(runner.spool_limit), "--spool-dir", str(spool),
        "--", sys.executable, str(fixture),
    )
    events = [event async for event in runner.start(turn)]
    assert events[-1].data["ok"] is True, events[-1].data
    result = next(event for event in events if event.kind == "tool_result")
    image, = result.data["images"]
    assert image["media_type"] == "image/png"
    assert image["data"] == b"\x89PNG\r\n\x1a\n" + bytes(range(256)) * 40
    assert "lgt-spool:" not in result.data["output"] and "[image: image/png" in result.data["output"]
    assert not spool.exists()


@pytest.mark.asyncio
async def test_sdk_host_rejects_oversized_line(tmp_path, monkeypatch):
    from lgt import sdk_host

    fixture = Path(__file__).with_name("fake_codex_sdk_server.py")
    monkeypatch.setenv("CODEX_FAKE_TRACE", str(tmp_path / "requests.jsonl"))
    log = tmp_path / "stderr.log"
    runner = CodexAppServerRunner(
        tool_output_cap=100, line_limit=512, cancel_grace_seconds=0.2,
        log_dir=tmp_path,
        launch_args_override=(
            sys.executable, str(Path(sdk_host.__file__)),
            "--log", str(log), "--line-limit", "512",
            "--", sys.executable, str(fixture),
        ),
    )
    events = [event async for event in runner.start(replace(sample_turn(tmp_path), prompt="oversize"))]
    assert events[-1].data["ok"] is False
    assert "exceeds 512 bytes" in log.read_text(encoding="utf-8", errors="replace")
    assert "exceeds 512 bytes" in events[-1].data["error"]["message"]


def test_sdk_host_stdin_eof_stops_child_ignoring_eof(tmp_path):
    from lgt import sdk_host

    child_code = "import os,time; print(os.getpid(), flush=True); time.sleep(60)"
    host = subprocess.Popen(
        [
            sys.executable, str(Path(sdk_host.__file__)),
            "--log", str(tmp_path / "stderr.log"), "--line-limit", "100",
            "--", sys.executable, "-c", child_code,
        ],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        cwd=tmp_path,
    )
    try:
        child_pid = int(host.stdout.readline())
        host.stdin.close()
        host.wait(timeout=4)
        if os.name == "nt":
            result = subprocess.run(
                ["tasklist", "/FI", f"PID eq {child_pid}", "/FO", "CSV"],
                capture_output=True, text=True, check=True,
            )
            assert f'"{child_pid}"' not in result.stdout
        else:
            with pytest.raises(ProcessLookupError):
                os.kill(child_pid, 0)
    finally:
        if host.poll() is None:
            host.kill()
            host.wait()


class SteerHandle(FakeHandle):
    def __init__(self, notes, refuse=False):
        super().__init__(notes)
        self.refuse = refuse
        self.steered = []

    async def steer(self, value):
        if self.refuse:
            raise RuntimeError("expectedTurnId does not match the active turn")
        self.steered.append(value)


async def steered_codex_run(tmp_path, handle, attachments=()):
    runner = CodexAppServerRunner(tool_output_cap=100, line_limit=1000, cancel_grace_seconds=.1,
                                  log_dir=tmp_path, client_factory=lambda _: FakeClient(handle))
    assert await runner.steer("before the turn") is False
    events, accepted = [], None
    async for event in runner.start(sample_turn(tmp_path)):
        events.append(event)
        if event.kind == "message" and accepted is None:
            accepted = await runner.steer("use blue", attachments)
    assert await runner.steer("after the turn") is False
    return events, accepted


@pytest.mark.asyncio
async def test_steering_continues_past_a_final_answer_as_a_new_reply(tmp_path):
    image = tmp_path / "shot.png"
    image.write_bytes(b"png")
    from lgt.models import Attachment
    handle = SteerHandle([
        note("item/completed", item={"id": "m1", "type": "agentMessage", "text": "first", "phase": "final_answer"}),
        note("item/started", item={"id": "u1", "type": "userMessage"}),
        note("item/completed", item={"id": "m2", "type": "agentMessage", "text": "second", "phase": "final_answer"}),
        note("turn/completed", turn=NS(id="t", status="completed")),
    ])
    events, accepted = await steered_codex_run(
        tmp_path, handle, (Attachment("i", "c", "shot.png", "image/png", 3, "", str(image)),))
    assert accepted is True
    [steered] = handle.steered
    assert steered[0].text == "use blue" and steered[1].path == str(image)
    assert [e.kind for e in events] == ["run_started", "message", "turn_completed", "message", "run_finished"]
    assert events[-1].data["ok"] is True


@pytest.mark.asyncio
async def test_refused_steering_reports_false_and_marks_no_boundary(tmp_path):
    handle = SteerHandle([
        note("item/completed", item={"id": "m1", "type": "agentMessage", "text": "only", "phase": "final_answer"}),
        note("item/started", item={"id": "r1", "type": "reasoning"}),
        note("turn/completed", turn=NS(id="t", status="completed")),
    ], refuse=True)
    events, accepted = await steered_codex_run(tmp_path, handle)
    assert accepted is False
    assert "turn_completed" not in [e.kind for e in events]
