from __future__ import annotations

import base64
import io
from dataclasses import replace
import json
import os
from pathlib import Path

import pytest

from lgt import sdk_host, tool_images
from lgt.models import Agent
from lgt.orchestrator import Orchestrator
from lgt.run_errors import MESSAGE_LIMIT, normalize_error
from lgt.store import Store
from lgt.streaming_adapter import tool_result
from tests.support import ControlledFactory, eventually, settings

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
JPEG = b"\xff\xd8\xff\xe0" + b"\x11" * 2000
B64_PNG = base64.b64encode(PNG).decode()
B64_JPEG = base64.b64encode(JPEG).decode()


def test_tool_result_lifts_mcp_and_anthropic_image_blocks():
    value = {"content": [
        {"type": "text", "text": "captured"},
        {"type": "image", "data": B64_PNG, "mimeType": "image/png"},
        {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": B64_JPEG}},
    ]}
    event = tool_result("call", value, 10_000)
    assert [image["media_type"] for image in event.data["images"]] == ["image/png", "image/jpeg"]
    assert event.data["images"][0]["data"] == PNG
    assert B64_PNG not in event.data["output"] and B64_JPEG not in event.data["output"]
    assert "[image: image/png" in event.data["output"]


def test_tool_result_finds_images_inside_a_json_encoded_text_block():
    # The Roblox Studio MCP server wraps its whole result in a JSON string.
    inner = json.dumps({"content": [{"type": "image", "data": B64_JPEG}]})
    event = tool_result("call", [{"type": "text", "text": inner}], 10_000)
    assert event.data["images"] == [{"media_type": "image/jpeg", "data": JPEG}]
    assert B64_JPEG not in event.data["output"]


def test_tool_result_ignores_non_images_and_untrusted_spool_names(tmp_path):
    secret = tmp_path / "secret.png"
    secret.write_bytes(PNG)
    value = [
        {"type": "image", "data": base64.b64encode(b"not an image").decode(), "mimeType": "image/png"},
        {"type": "image", "data": "lgt-spool:../secret.png", "mimeType": "image/png"},
        {"type": "image", "data": "!!not base64!!", "mimeType": "image/png"},
    ]
    event = tool_result("call", value, 10_000, image_dir=tmp_path / "spool")
    assert "images" not in event.data
    assert secret.exists()


def test_tool_result_reads_and_removes_spooled_images(tmp_path):
    (tmp_path / "abc.png").write_bytes(PNG)
    value = {"content": [{"type": "image", "data": "lgt-spool:abc.png", "mimeType": "image/png"}]}
    event = tool_result("call", value, 10_000, image_dir=tmp_path)
    assert event.data["images"] == [{"media_type": "image/png", "data": PNG}]
    assert not (tmp_path / "abc.png").exists()


def _pump(monkeypatch, data: bytes, line_limit: int, spool_limit: int, spool_dir: Path) -> bytes:
    # A file stands in for the app-server's stdout: a pipe would block on
    # Windows once its small buffer fills, before the pump starts reading.
    source_path = spool_dir.parent / f"{spool_dir.name}-stdout.bin"
    source_path.write_bytes(data)
    out = io.BytesIO()
    monkeypatch.setattr(sdk_host, "_write_all", lambda _fd, chunk: out.write(chunk))
    with source_path.open("rb", buffering=0) as source:
        sdk_host._stdout_pump(source, line_limit, spool_limit, spool_dir)
    return out.getvalue()


def test_host_shrinks_an_oversized_line_by_spooling_its_images(monkeypatch, tmp_path):
    big = b"\x89PNG\r\n\x1a\n" + os.urandom(6000)
    notification = {"method": "item/completed", "params": {"item": {"type": "mcpToolCall", "result": {
        "content": [{"type": "text", "text": json.dumps({"content": [
            {"type": "image", "data": base64.b64encode(big).decode()}]})}]}}}}
    small = b'{"method":"ping"}\n'
    data = small + json.dumps(notification).encode() + b"\n" + small
    forwarded = _pump(monkeypatch, data, 1000, 20_000, tmp_path)
    lines = forwarded.splitlines()
    assert lines[0] == small.strip() and lines[2] == small.strip()
    assert len(lines[1]) <= 1000
    spooled = list(tmp_path.glob("*.png"))
    assert len(spooled) == 1 and spooled[0].read_bytes() == big
    assert f"lgt-spool:{spooled[0].name}" in lines[1].decode()


def test_host_still_refuses_oversized_lines_without_images(monkeypatch, tmp_path):
    data = json.dumps({"text": "x" * 5000}).encode() + b"\n"
    with pytest.raises(ValueError, match="exceeds 1000 bytes"):
        _pump(monkeypatch, data, 1000, 20_000, tmp_path)


def test_host_refuses_lines_past_the_spool_limit(monkeypatch, tmp_path):
    data = b'{"text": "' + b"x" * 50_000 + b'"}\n'
    with pytest.raises(ValueError, match="exceeds 20000 bytes"):
        _pump(monkeypatch, data, 1000, 20_000, tmp_path)


def test_failure_messages_are_shortened():
    error = normalize_error("Invalid JSON-RPC line: '" + "A" * 100_000 + "'")
    assert len(error["message"]) <= MESSAGE_LIMIT + 20
    assert error["message"].startswith("Invalid JSON-RPC line")


@pytest.fixture
async def workspace(tmp_path):
    store = Store(tmp_path / "db.sqlite")
    factory = ControlledFactory()
    orch = Orchestrator(store, settings(tmp_path), factory, lambda *args: True, human_id="local")
    orch.put_agent(Agent("alpha", "alpha", "alpha", "specialist", "codex", "", "help"))
    channel = orch.create_channel("test", agent_ids=["alpha"], primary_agent_id="alpha")
    await orch.start()
    yield orch, store, factory, channel.channel_id
    await orch.close()
    store.close()


@pytest.mark.asyncio
async def test_tool_result_images_become_attachments_of_the_event(workspace):
    orch, store, factory, cid = workspace
    await orch.patch_channel(cid, focus_mode=True)
    count = len(factory.started)
    await orch.send_message(cid, "Take a screenshot", ["alpha"])
    await eventually(lambda: len(factory.started) == count + 1)
    runner = factory.started[-1]
    runner.emit("tool_call", tool_call_id="shot", tool="screen_capture", input={})
    runner.emit("tool_result", **tool_result("shot", {"content": [
        {"type": "image", "data": B64_PNG, "mimeType": "image/png"}]}, 10_000).data)
    await eventually(lambda: any(e.kind == "tool_result" for e in store.events(cid)))
    event = next(e for e in store.events(cid) if e.kind == "tool_result")
    summary, = event.payload["images"]
    assert summary["media_type"] == "image/png" and summary["size_bytes"] == len(PNG)
    attachment = store.get_attachment(summary["attachment_id"])
    assert attachment.message_seq == event.seq
    assert Path(attachment.path).read_bytes() == PNG
    assert "data" not in json.dumps(event.payload["images"])
    runner.finish()


@pytest.mark.asyncio
async def test_tool_result_images_over_the_size_limit_are_counted_not_kept(workspace, monkeypatch):
    orch, store, factory, cid = workspace
    monkeypatch.setattr(orch, "settings", replace(orch.settings, attachment_max_bytes=10))
    await orch.patch_channel(cid, focus_mode=True)
    count = len(factory.started)
    await orch.send_message(cid, "Take a screenshot", ["alpha"])
    await eventually(lambda: len(factory.started) == count + 1)
    runner = factory.started[-1]
    runner.emit("tool_result", **tool_result("shot", [
        {"type": "image", "data": B64_PNG, "mimeType": "image/png"}], 10_000).data)
    await eventually(lambda: any(e.kind == "tool_result" for e in store.events(cid)))
    event = next(e for e in store.events(cid) if e.kind == "tool_result")
    assert event.payload["images"] == [] and event.payload["images_omitted"] == 1
    runner.finish()


def test_tool_result_lifts_codex_generated_images():
    item = {"id": "ig", "type": "imageGeneration", "status": "completed", "revisedPrompt": "a store icon",
            "result": B64_PNG, "savedPath": None}
    event = tool_result("ig", item, 10_000)
    assert event.data["images"] == [{"media_type": "image/png", "data": PNG}]
    assert B64_PNG not in event.data["output"] and "a store icon" in event.data["output"]


def test_host_shrinks_a_generated_image_line_keeping_the_item_shape(monkeypatch, tmp_path):
    big = b"\x89PNG\r\n\x1a\n" + os.urandom(6000)
    notification = {"method": "item/completed", "params": {"item": {
        "id": "ig", "type": "imageGeneration", "status": "completed",
        "result": base64.b64encode(big).decode()}}}
    forwarded = _pump(monkeypatch, json.dumps(notification).encode() + b"\n", 1000, 20_000, tmp_path)
    item = json.loads(forwarded)["params"]["item"]
    assert item["type"] == "imageGeneration" and item["status"] == "completed"
    spooled, = tmp_path.glob("*.png")
    assert item["result"] == f"lgt-spool:{spooled.name}" and spooled.read_bytes() == big
