from __future__ import annotations

import json
import sys
from dataclasses import replace
from pathlib import Path

import pytest

from lgt.harnesses import HarnessRegistry
from lgt.models import Agent, Attachment, Channel, Run, Turn, WorkspaceError
from lgt.streaming_adapter import ClaudeRunner, CustomRunner, GeminiRunner, tool_call
from tests.support import settings


FIXTURE = str(Path(__file__).with_name("fake_streaming_cli.py"))


def turn(tmp_path, harness):
    agent = Agent("a", "a", "A", "Helper", harness, "sonnet" if harness == "claude" else "auto", "Help")
    if harness == "custom":
        agent = replace(agent, command=[sys.executable, FIXTURE])
    channel = Channel("c", "channel", "work", str(tmp_path), False)
    run = Run("r", "c", "a", 1, 1, 1, "cold", harness, str(tmp_path))
    return Turn(run, agent, channel, "Hello", None)


@pytest.mark.parametrize("kind,runner", [("claude", ClaudeRunner), ("gemini", GeminiRunner), ("custom", CustomRunner)])
@pytest.mark.asyncio
async def test_streaming_adapters_normalize_subprocess(tmp_path, monkeypatch, kind, runner):
    monkeypatch.setenv("LGT_FAKE_HARNESS", kind)
    instance = runner((sys.executable, FIXTURE), tool_output_cap=7, line_limit=8192,
                      cancel_grace_seconds=.1, log_dir=tmp_path)
    events = [item async for item in instance.start(turn(tmp_path, kind))]
    assert events[-1].data["ok"] is True
    assert next(e for e in events if e.kind == "run_started").data["harness_session_id"] == f"{kind}-1"
    call = next(e for e in events if e.kind == "tool_call")
    result = next(e for e in events if e.kind == "tool_result")
    assert call.data["tool"] in ("read", "bash")
    assert result.data["bytes"] == len("line1\nline2\n" if kind != "custom" else "hello\nworld\n")
    assert result.data["lines"] == 2 and result.data["truncated"]
    report = next(e for e in events if e.kind == "usage").data
    assert report["tokens_in"] > 0
    if kind == "claude":
        assert report["tokens_total"] == 16
    if kind == "custom":
        assert call.data["label"] == "Custom shell"
        assert call.data["summary"] == "Run fixture command"
        assert report["tokens_cached_in"] == 1
        assert report["tokens_cache_creation"] == 3
        assert report["tokens_reasoning"] == 5
        assert report["tokens_total"] == 11
        assert report["context_tokens"] == 100


@pytest.mark.asyncio
async def test_gemini_takes_a_prompt_too_long_for_a_command_line(tmp_path):
    cli = """if True:
        import json, sys
        sys.stdin.reconfigure(encoding="utf-8")
        prompt = sys.stdin.read()
        print(json.dumps({"type": "init", "session_id": "g"}))
        print(json.dumps({"type": "message", "role": "assistant", "content": json.dumps([prompt, sys.argv[1:]])}))
        print(json.dumps({"type": "result", "status": "success"}))
    """
    prompt = "first line\n" + "é history % & \"quoted\"\n" * 10_000 + "the newest request"
    runner = GeminiRunner((sys.executable, "-c", cli), tool_output_cap=100, line_limit=1 << 20,
                          cancel_grace_seconds=.1, log_dir=tmp_path)
    events = [item async for item in runner.start(replace(turn(tmp_path, "gemini"), prompt=prompt))]
    assert events[-1].data["ok"] is True, events[-1].data
    received, arguments = json.loads(events[-1].data["final_message"]["text"])
    assert received == "Help\n\n" + prompt
    assert arguments == ["--output-format", "stream-json", "--model", "auto", "--approval-mode", "yolo"]


@pytest.mark.asyncio
async def test_claude_oversized_tool_result_is_omitted_not_fatal(tmp_path, monkeypatch):
    monkeypatch.setenv("LGT_FAKE_HARNESS", "claude")
    monkeypatch.setenv("LGT_FAKE_OVERSIZED", "image")
    runner = ClaudeRunner((sys.executable, FIXTURE), tool_output_cap=1000, line_limit=8192,
                          cancel_grace_seconds=.1, log_dir=tmp_path)
    events = [item async for item in runner.start(turn(tmp_path, "claude"))]
    assert events[-1].data["ok"] is True
    result = next(e for e in events if e.kind == "tool_result")
    assert result.data["tool_call_id"] == "t1" and result.data["truncated"] is True
    assert result.data["bytes"] > 8192
    assert "Output omitted" in result.data["output"] and "8192-byte" in result.data["output"]


@pytest.mark.asyncio
async def test_claude_oversized_non_tool_result_still_fails(tmp_path, monkeypatch):
    monkeypatch.setenv("LGT_FAKE_HARNESS", "claude")
    monkeypatch.setenv("LGT_FAKE_OVERSIZED", "message")
    runner = ClaudeRunner((sys.executable, FIXTURE), tool_output_cap=1000, line_limit=8192,
                          cancel_grace_seconds=.1, log_dir=tmp_path)
    events = [item async for item in runner.start(turn(tmp_path, "claude"))]
    assert events[-1].data["ok"] is False
    assert "exceeds 8192 bytes" in events[-1].data["error"]["message"]


@pytest.mark.parametrize("trailing", ["invalid", "message", "terminal"])
@pytest.mark.asyncio
async def test_post_terminal_corruption_fails_custom_run(tmp_path, monkeypatch, trailing):
    monkeypatch.setenv("LGT_FAKE_HARNESS", "custom")
    monkeypatch.setenv("LGT_FAKE_TRAILING_CORRUPT", trailing)
    runner = CustomRunner((), tool_output_cap=100, line_limit=8192,
                          cancel_grace_seconds=.1, log_dir=tmp_path)
    events = [event async for event in runner.start(turn(tmp_path, "custom"))]
    assert events[-1].kind == "run_finished"
    assert events[-1].data["ok"] is False
    assert events[-1].data["error"]["code"] == "harness"


def test_custom_terminal_error_keeps_structured_details(tmp_path):
    runner = CustomRunner((), tool_output_cap=100, line_limit=8192,
                          cancel_grace_seconds=.1, log_dir=tmp_path)
    detail = {"code": "auth", "message": "Sign in", "exit_code": 42, "signal": None}
    event = runner.translate({"type": "run_finished", "ok": False, "error": detail, "exit_code": 42})[0]
    assert event.data["error"] == detail
    assert event.data["exit_code"] == 42


def test_tool_names_and_change_summary_are_human_readable():
    assert tool_call("w", "webSearch", {"query": "Python"}).data["tool"] == "web_fetch"
    changed = tool_call("e", "fileChange", {"changes": [{"path": "src/app.py"}]})
    assert changed.data["label"] == "Edit"
    assert "src/app.py" in changed.data["summary"]


@pytest.mark.asyncio
async def test_claude_stream_input_sends_native_image_and_pdf(tmp_path, monkeypatch):
    import base64
    import json

    monkeypatch.setenv("LGT_FAKE_HARNESS", "claude")
    trace = tmp_path / "input.json"
    monkeypatch.setenv("LGT_FAKE_TRACE", str(trace))
    image = tmp_path / "diagram.png"
    pdf = tmp_path / "report.pdf"
    image.write_bytes(b"image")
    pdf.write_bytes(b"pdf")
    attachments = (
        Attachment("i", "c", image.name, "image/png", 5, "", str(image)),
        Attachment("p", "c", pdf.name, "application/pdf", 3, "", str(pdf)),
    )
    selected = replace(turn(tmp_path, "claude"), attachments=attachments)
    runner = ClaudeRunner((sys.executable, FIXTURE), tool_output_cap=100,
                          line_limit=8192, cancel_grace_seconds=.1, log_dir=tmp_path)
    events = [event async for event in runner.start(selected)]
    assert events[-1].data["ok"] is True
    request = json.loads(trace.read_text(encoding="utf-8"))
    blocks = request["message"]["content"]
    assert blocks[0]["text"] == "Hello"
    assert blocks[1]["type"] == "image" and base64.b64decode(blocks[1]["source"]["data"]) == b"image"
    assert blocks[2]["type"] == "document" and base64.b64decode(blocks[2]["source"]["data"]) == b"pdf"


@pytest.mark.asyncio
async def test_registry_rejects_unenforceable_and_unknown_tools(tmp_path):
    registry = HarnessRegistry(settings(tmp_path), claude_command=(sys.executable, FIXTURE),
                               gemini_command=(sys.executable, FIXTURE))
    claude = replace(turn(tmp_path, "claude").agent, allowed_tools=["Read", "Grep"])
    registry.validate_agent(claude)
    with pytest.raises(WorkspaceError, match="unsupported tools"):
        registry.validate_agent(replace(claude, allowed_tools=["Unlisted"]))
    with pytest.raises(WorkspaceError, match="cannot enforce"):
        registry.validate_agent(replace(turn(tmp_path, "gemini").agent, allowed_tools=["Bash"]))
    with pytest.raises(WorkspaceError, match="unsafe"):
        registry.validate_agent(replace(claude, extra_args=["--tools", "Bash"]))
    with pytest.raises(WorkspaceError, match="positive integer"):
        registry.validate_agent(replace(claude, extra_args=["--max-turns", "0"]))
    with pytest.raises(WorkspaceError, match="positive and finite"):
        registry.validate_agent(replace(claude, extra_args=["--max-budget-usd", "NaN"]))
    with pytest.raises(WorkspaceError, match="model"):
        registry.validate_agent(replace(claude, model="imaginary-model"))
    with pytest.raises(WorkspaceError, match="model"):
        registry.validate_agent(replace(turn(tmp_path, "gemini").agent, model="imaginary-model"))
    await registry.prepare_agent(turn(tmp_path, "custom").agent)
    registry.validate_agent(turn(tmp_path, "custom").agent)
    custom = replace(turn(tmp_path, "custom").agent, extra_args=["--profile", "fast"])
    await registry.prepare_agent(custom)
    registry.validate_agent(custom)
    assert registry.runner("custom").argv(replace(turn(tmp_path, "custom"), agent=custom))[-2:] == ("--profile", "fast")
    assert registry.capabilities_for(custom)["resume"] is False


def test_claude_allowlist_restricts_tools_in_command(tmp_path):
    runner = ClaudeRunner((sys.executable, FIXTURE), tool_output_cap=100,
                          line_limit=8192, cancel_grace_seconds=.1, log_dir=tmp_path)
    selected = replace(turn(tmp_path, "claude").agent, allowed_tools=["Read", "Grep"])
    argv = runner.argv(replace(turn(tmp_path, "claude"), agent=selected))
    assert argv[argv.index("--tools") + 1] == "Read,Grep"
    assert argv[argv.index("--disallowedTools") + 1] == "mcp__*"
    assert argv[argv.index("--permission-mode") + 1] == "dontAsk"


def test_claude_terminal_result_carries_authoritative_final_text(tmp_path):
    runner = ClaudeRunner(("claude",), tool_output_cap=100, line_limit=8192,
                          cancel_grace_seconds=.1, log_dir=tmp_path)
    runner.translate({"type": "assistant", "message": {"content": [{"type": "text", "text": "Progress"}]}})
    terminal = runner.translate({"type": "result", "is_error": False, "result": "Final result\n\nSecond paragraph"})[-1]
    assert terminal.kind == "run_finished"
    assert terminal.data["ok"] is True
    assert terminal.data["final_message"] == {"text": "Final result\n\nSecond paragraph"}


def test_claude_rate_limit_event_becomes_a_limits_snapshot(tmp_path):
    runner = ClaudeRunner(("claude",), tool_output_cap=100, line_limit=8192,
                          cancel_grace_seconds=.1, log_dir=tmp_path)
    # Captured from `claude -p --output-format stream-json` (CLI 2.1.341).
    event = {"type": "rate_limit_event", "rate_limit_info": {
        "status": "allowed", "resetsAt": 1796880600, "rateLimitType": "five_hour",
        "overageStatus": "rejected", "isUsingOverage": False,
        "unifiedWindows": {
            "five_hour": {"utilization": 0.03, "resetsAt": 1796880600, "status": "allowed"},
            "seven_day": {"utilization": 0.63, "resetsAt": 1796878800, "status": "allowed"}}}}
    [limits] = runner.translate(event)
    assert limits.kind == "limits"
    assert limits.data["snapshot"] == {
        "primary": {"used_percent": 3, "window_duration_mins": 300, "resets_at": 1796880600},
        "secondary": {"used_percent": 63, "window_duration_mins": 10080, "resets_at": 1796878800}}


@pytest.mark.parametrize("info", [None, {}, {"unifiedWindows": {}}, {"unifiedWindows": {"five_hour": {"status": "allowed"}}}])
def test_claude_rate_limit_event_without_windows_is_ignored(tmp_path, info):
    runner = ClaudeRunner(("claude",), tool_output_cap=100, line_limit=8192,
                          cancel_grace_seconds=.1, log_dir=tmp_path)
    assert runner.translate({"type": "rate_limit_event", "rate_limit_info": info}) == []


def test_claude_rate_limit_event_keeps_the_window_it_reports(tmp_path):
    runner = ClaudeRunner(("claude",), tool_output_cap=100, line_limit=8192,
                          cancel_grace_seconds=.1, log_dir=tmp_path)
    [limits] = runner.translate({"type": "rate_limit_event", "rate_limit_info": {
        "unifiedWindows": {"seven_day": {"utilization": 1.2, "resetsAt": 5}}}})
    assert limits.data["snapshot"] == {
        "secondary": {"used_percent": 100, "window_duration_mins": 10080, "resets_at": 5}}


@pytest.mark.parametrize("completed_message", [True, False])
def test_gemini_final_text_excludes_earlier_tool_rounds(tmp_path, completed_message):
    runner = GeminiRunner(("gemini",), tool_output_cap=100, line_limit=8192,
                          cancel_grace_seconds=.1, log_dir=tmp_path)
    runner.translate({"type": "message", "role": "assistant", "content": "Old progress", "delta": True})
    runner.translate({"type": "tool_use", "tool_id": "t1", "tool_name": "read", "parameters": {}})
    runner.translate({"type": "tool_result", "tool_id": "t1", "output": "secret"})
    runner.translate({"type": "message", "role": "assistant", "content": "Final ", "delta": True})
    runner.translate({"type": "message", "role": "assistant", "content": "reply", "delta": True})
    if completed_message:
        runner.translate({"type": "message", "role": "assistant", "content": "Final reply"})
    terminal = runner.translate({"type": "result", "status": "success"})[-1]
    assert terminal.data["final_message"] == {"text": "Final reply"}


def test_custom_message_phase_is_optional_and_preserves_transfer_metadata(tmp_path):
    runner = CustomRunner(("custom",), tool_output_cap=100, line_limit=8192,
                          cancel_grace_seconds=.1, log_dir=tmp_path)
    transfer = {"mode": "delegation", "target": "beta", "text": "Review this"}
    event = runner.translate({"type": "message", "text": "Done", "phase": "final_answer", "transfer": transfer})[0]
    assert event.data == {"text": "Done", "phase": "final_answer", "transfer": transfer}
    assert runner.translate({"type": "message", "text": "Legacy"})[0].data == {"text": "Legacy"}
    with pytest.raises(ValueError, match="phase"):
        runner.translate({"type": "message", "text": "Invalid", "phase": "unknown"})


def test_custom_adapter_preserves_structured_transfer_metadata(tmp_path):
    runner = CustomRunner((sys.executable, FIXTURE), tool_output_cap=100,
                          line_limit=8192, cancel_grace_seconds=.1, log_dir=tmp_path)
    handoff = {"mode": "handoff", "target": "assistant", "text": "Schedule the meeting"}
    output, = runner.translate({"type": "message", "text": "Passing the task along", "transfer": handoff})
    assert output.kind == "message" and output.data["transfer"] == handoff


@pytest.mark.asyncio
async def test_registry_scan_finds_cli_without_model_call(tmp_path, monkeypatch):
    monkeypatch.setenv("LGT_FAKE_HARNESS", "claude")
    registry = HarnessRegistry(settings(tmp_path), claude_command=(sys.executable, FIXTURE),
                               gemini_command=(sys.executable, FIXTURE))
    entries = await registry.scan()
    assert {entry["harness"] for entry in entries} == {"codex", "claude", "gemini", "custom"}
    assert next(e for e in entries if e["harness"] == "claude")["auth"] == "signed_in"


@pytest.mark.parametrize("failure", ["malformed", "oversize", "timeout"])
@pytest.mark.asyncio
async def test_custom_probe_rejects_broken_contract_and_reaps_process(tmp_path, monkeypatch, failure):
    monkeypatch.setenv("LGT_FAKE_PROBE", failure)
    registry = HarnessRegistry(settings(tmp_path))
    with pytest.raises(WorkspaceError, match="custom harness probe failed"):
        await registry.probe_custom([sys.executable, FIXTURE])


async def steered_run(tmp_path, monkeypatch, mode):
    import asyncio

    monkeypatch.setenv("LGT_FAKE_HARNESS", "claude")
    monkeypatch.setenv("LGT_FAKE_STEER", mode)
    runner = ClaudeRunner((sys.executable, FIXTURE), tool_output_cap=100, line_limit=8192,
                          cancel_grace_seconds=.1, log_dir=tmp_path)
    events = []
    async with asyncio.timeout(20):
        async for event in runner.start(turn(tmp_path, "claude")):
            events.append(event)
            if event.kind == "tool_call":
                assert await runner.steer("use blue") is True
    # stdin closed with the first result, so later input is refused.
    assert await runner.steer("too late") is False
    return events


@pytest.mark.asyncio
async def test_claude_steering_input_joins_the_running_turn(tmp_path, monkeypatch):
    events = await steered_run(tmp_path, monkeypatch, "inject")
    assert "turn_completed" not in [e.kind for e in events]
    assert events[-1].data["ok"] is True and events[-1].data["exit_code"] == 0
    assert events[-1].data["final_message"] == {"text": "handled use blue"}


@pytest.mark.asyncio
async def test_claude_follow_up_turn_marks_the_earlier_answer(tmp_path, monkeypatch):
    events = await steered_run(tmp_path, monkeypatch, "followup")
    kinds = [e.kind for e in events]
    boundary = kinds.index("turn_completed")
    assert events[boundary].data == {"final_message": {"text": "first answer"}}
    messages = [(i, e.data["text"]) for i, e in enumerate(events) if e.kind == "message"]
    assert messages == [(messages[0][0], "first answer"), (boundary + 1, "then use blue")]
    assert messages[0][0] < boundary
    assert kinds.count("turn_completed") == 1 and kinds.count("run_finished") == 1
    assert events[-1].data["ok"] is True and events[-1].data["final_message"] == {"text": "then use blue"}


def test_claude_runner_refuses_steering_without_a_process(tmp_path):
    import asyncio

    runner = ClaudeRunner(("claude",), tool_output_cap=100, line_limit=8192,
                          cancel_grace_seconds=.1, log_dir=tmp_path)
    assert asyncio.run(runner.steer("hello")) is False
    assert not hasattr(GeminiRunner, "steer") and not hasattr(CustomRunner, "steer")


def _registry_with_catalog(tmp_path, **entries):
    registry = HarnessRegistry(settings(tmp_path))
    registry._catalog = [{"harness": name, "found": True, "auth": "signed_in", **values}
                         for name, values in entries.items()]
    return registry


@pytest.mark.asyncio
async def test_fetch_limits_reads_each_signed_in_harness_and_skips_failures(tmp_path):
    registry = _registry_with_catalog(tmp_path, codex={}, claude={})

    async def codex():
        return {"primary": {"usedPercent": 12}}

    async def claude():
        raise RuntimeError("boom")

    registry._codex_limits, registry._claude_limits = codex, claude
    assert await registry.fetch_limits() == {"codex": {"primary": {"usedPercent": 12}}}


@pytest.mark.asyncio
async def test_fetch_limits_skips_missing_signed_out_and_broken_harnesses(tmp_path):
    registry = _registry_with_catalog(tmp_path, codex={"error": "too old"}, claude={"auth": "signed_out"})
    registry._codex_limits = registry._claude_limits = lambda: pytest.fail("must not be probed")
    assert await registry.fetch_limits() == {}


@pytest.mark.asyncio
async def test_claude_limits_probe_runs_a_tool_free_turn_and_parses_the_event(tmp_path, monkeypatch):
    registry = HarnessRegistry(settings(tmp_path), claude_command=("claude",))
    calls = []

    async def invoke(argv, cwd, prompt, timeout, *, output_limit_bytes):
        calls.append(argv)
        return "\n".join([
            '{"type":"system","subtype":"init"}', "not json",
            '{"type":"rate_limit_event","rate_limit_info":{"unifiedWindows":'
            '{"five_hour":{"utilization":0.5,"resetsAt":10}}}}',
            '{"type":"result","subtype":"success"}'])

    monkeypatch.setattr("lgt.harnesses.invoke_cli", invoke)
    assert await registry._claude_limits() == {
        "primary": {"used_percent": 50, "window_duration_mins": 300, "resets_at": 10}}
    argv = calls[0]
    assert argv[argv.index("--tools") + 1] == "" and "--no-session-persistence" in argv
    assert argv[argv.index("--model") + 1] == "haiku"
