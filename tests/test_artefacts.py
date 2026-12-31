from dataclasses import replace
import json
import os
from pathlib import Path
import time
from types import SimpleNamespace

import httpx
import pytest

from lgt import artefacts
from lgt.gateway import create_app
from lgt.models import Channel, WorkspaceError
from tests.test_orchestrator import workspace
from tests.support import eventually


@pytest.fixture
def channel(tmp_path):
    return Channel("channel-a", "channel", "test", str(tmp_path), False)


def test_listing_is_newest_first(channel):
    directory = artefacts.root(channel, setup=True)
    for name, mtime in (("old.md", 1_700_000_000), ("b-new.md", 1_800_000_000), ("a-new.md", 1_800_000_000)):
        (directory / name).write_text("x")
        os.utime(directory / name, (mtime, mtime))
    listed = artefacts.listing(channel)
    assert [f["name"] for f in listed] == ["a-new.md", "b-new.md", "old.md"]
    assert listed[0]["modified_at"] == "2027-01-15T08:00:00.000000+00:00"


def test_folder_is_source_of_truth_and_isolated(channel):
    directory = artefacts.root(channel, setup=True)
    (directory / "plan.md").write_text("# Plan")
    (directory / "ignored.txt").write_text("not supported")
    assert [f["name"] for f in artefacts.listing(channel)] == ["plan.md"]
    assert artefacts.listing(replace(channel, channel_id="channel-b")) == []
    (directory / "plan.md").rename(directory / "renamed.md")
    assert artefacts.listing(channel)[0]["name"] == "renamed.md"
    (directory / "renamed.md").rename(directory.parent / "moved.md")
    assert artefacts.listing(channel) == []
    (directory / "plan.md").write_text("# Plan")
    assert artefacts.listing(replace(channel, cwd=str(directory / "elsewhere"))) == []
    directory.rename(directory.with_name("renamed-channel"))
    assert artefacts.listing(channel) == []


def test_paths_and_symlinks_cannot_escape(channel, tmp_path):
    directory = artefacts.root(channel, setup=True)
    outside = tmp_path / "private.md"
    outside.write_text("secret")
    (directory / "link.md").symlink_to(outside)
    for name in ("../private.md", str(outside), "link.md", "a\\b.md", "a:stream.md"):
        with pytest.raises(WorkspaceError):
            artefacts.path_for(channel, name)
    assert artefacts.listing(channel) == []
    (directory / "link.md").unlink()
    directory.rmdir()
    directory.symlink_to(tmp_path, target_is_directory=True)
    with pytest.raises(WorkspaceError):
        artefacts.root(channel, setup=True)


def test_announcement_only_accepts_complete_control_message(channel):
    directory = artefacts.root(channel, setup=True)
    (directory / "plan.md").write_text("# Plan")
    control = '```lgt-artefact\n{"name":"plan.md","path":"plan.md"}\n```'
    assert artefacts.announced_file(channel, artefacts.announcement(control))["kind"] == "markdown"
    for example in ("Example:\n" + control, "````markdown\n" + control + "\n````", "> " + control):
        assert artefacts.announcement(example) is None
    with pytest.raises(WorkspaceError):
        artefacts.announcement('```lgt-artefact\n{}\n```')
    with pytest.raises(WorkspaceError):
        artefacts.announced_file(channel, {"name": "plan.md", "path": str(directory.parent / "plan.md")})


def test_split_announcement_accepts_a_block_that_ends_the_reply():
    control = '```lgt-artefact\n{"name":"plan.md","path":"plan.md"}\n```'
    value = {"name": "plan.md", "path": "plan.md"}
    assert artefacts.split_announcement(control) == ("", value)
    assert artefacts.split_announcement("Here is the plan.\n\nSources: [a](b)\n\n" + control + "\n") == (
        "Here is the plan.\n\nSources: [a](b)", value)
    for text in (
        "Example:\n" + control + "\nThen keep going.",          # quoted mid-message
        "> " + control,                                          # blockquoted
        "````markdown\n" + control + "\n````",                   # inside another fence
        "```\nunclosed example\n" + control,                      # inside an unclosed fence
        "Use the format " + control,                             # not at the start of a line
    ):
        assert artefacts.split_announcement(text) == (text, None)
    # Only the last block counts; an earlier example stays in the prose.
    text = "Format:\n\n" + control + "\n\nDone.\n\n" + control.replace("plan.md", "final.md")
    assert artefacts.split_announcement(text) == ("Format:\n\n" + control + "\n\nDone.", {"name": "final.md", "path": "final.md"})
    with pytest.raises(WorkspaceError):
        artefacts.split_announcement("Reply\n```lgt-artefact\n{}\n```")


def test_edited_file_stays_readable(channel):
    path = artefacts.root(channel, setup=True) / "plan.md"
    path.write_bytes(b"first")
    time.sleep(0.05)  # Longer than a Windows clock tick, so creation and change times differ.
    path.write_bytes(b"second version")
    metadata, data = artefacts.read(channel, "plan.md")
    assert data == b"second version"
    assert artefacts.read(channel, "plan.md", revision=metadata["revision"]) == (metadata, data)


def test_read_allows_windows_change_time_on_an_open_file(channel, monkeypatch):
    # Windows: os.stat gives the creation time as st_ctime, os.fstat the last change.
    (artefacts.root(channel, setup=True) / "plan.md").write_bytes(b"plan")
    fstat = os.fstat

    def windows_fstat(fd):
        info = fstat(fd)
        return SimpleNamespace(st_mode=info.st_mode, st_dev=info.st_dev, st_ino=info.st_ino, st_size=info.st_size,
                               st_mtime_ns=info.st_mtime_ns, st_ctime_ns=info.st_ctime_ns + 15_600_000)

    monkeypatch.setattr(artefacts.os, "fstat", windows_fstat)
    metadata, data = artefacts.read(channel, "plan.md")
    assert data == b"plan"
    assert artefacts.read(channel, "plan.md", revision=metadata["revision"]) == (metadata, data)


@pytest.mark.parametrize("check, change_first", [
    pytest.param(1, True, id="before the read"),
    pytest.param(2, True, id="during the read"),
    pytest.param(2, False, id="after the read"),
])
def test_read_rejects_a_file_that_changes_meanwhile(channel, monkeypatch, check, change_first):
    path = artefacts.root(channel, setup=True) / "plan.md"
    path.write_bytes(b"plan")
    fstat, calls = os.fstat, []

    def changing_fstat(fd):
        calls.append(fd)
        if len(calls) != check:
            return fstat(fd)
        if change_first:
            path.write_bytes(b"another plan")
        info = fstat(fd)
        if not change_first:
            path.write_bytes(b"another plan")
        return info

    monkeypatch.setattr(artefacts.os, "fstat", changing_fstat)
    with pytest.raises(artefacts.ArtefactChanged):
        artefacts.read(channel, "plan.md")
    assert len(calls) == check


@pytest.mark.asyncio
async def test_setup_announcement_update_and_mutations(workspace):
    orch, store, factory, channel = workspace
    await orch.send_message(channel.channel_id, "Make a plan")
    await eventually(lambda: len(factory.started) == 1)
    runner = factory.started[0]
    directory = artefacts.root(channel)
    # The prompt quotes the directory as a JSON string (backslashes escaped on Windows).
    assert directory.is_dir() and json.dumps(str(directory)) in runner.turn.prompt
    path = directory / "plan.md"
    path.write_text("# One")
    control = '```lgt-artefact\n' + json.dumps({"name": path.name, "path": str(path)}) + '\n```'
    runner.emit("text_delta", text=control)
    await eventually(lambda: bool(orch._partials))
    assert not any(e.payload.get("artefact") for e in store.events(channel.channel_id))
    runner.emit("message", text=control)
    await eventually(lambda: any(e.payload.get("artefact") for e in store.events(channel.channel_id)))
    path.write_text("# Updated")
    runner.finish(control)
    await eventually(lambda: len([e for e in store.events(channel.channel_id) if e.payload.get("artefact")]) == 2)
    await orch.mutate_artefact(channel.channel_id, "plan.md", "renamed.md")
    assert not path.exists() and (directory / "renamed.md").is_file()
    (directory / "exists.md").write_text("exists")
    with pytest.raises(WorkspaceError):
        await orch.mutate_artefact(channel.channel_id, "renamed.md", "exists.md")
    await orch.mutate_artefact(channel.channel_id, "renamed.md", None)
    assert not (directory / "renamed.md").exists()
    assert store.events(channel.channel_id)[-1].kind == "artefact_changed"


@pytest.mark.asyncio
async def test_api_preview_capability_and_filesystem_changes(workspace):
    orch, _, _, channel = workspace
    directory = artefacts.root(channel, setup=True)
    (directory / "visual.html").write_text("<script>document.body.textContent='OK'</script>")
    prefix = f"/channels/{channel.channel_id}/artefacts"
    app = create_app(orch, manage_lifespan=False, daemon=SimpleNamespace(token="test-token"))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://localhost") as client:
        assert (await client.get(prefix)).status_code == 401
        client.headers["Authorization"] = "Bearer test-token"
        assert (await client.get(prefix)).json()[0]["name"] == "visual.html"
        raw = await client.get(prefix + "/content", params={"path": "visual.html"})
        assert raw.headers["content-type"].startswith("text/plain")
        assert (await client.get(prefix + "/content", params={"path": "../secret.md"})).status_code == 400
        issued = (await client.post(prefix + "/preview", params={"path": "visual.html"})).json()
        assert issued["revision"] == raw.headers["x-artefact-revision"]
        ticket = issued["url"]
        client.headers.clear()
        preview = await client.get(ticket, headers={"Origin": "null"})
        assert preview.status_code == 200
        assert "sandbox allow-scripts" in preview.headers["content-security-policy"]
        assert "allow-same-origin" not in preview.headers["content-security-policy"]
        assert (await client.get(ticket)).status_code == 404
        assert (await client.get(prefix, headers={"Origin": "null"})).status_code == 403
        client.headers["Authorization"] = "Bearer test-token"
        stale = (await client.post(prefix + "/preview", params={"path": "visual.html"})).json()["url"]
        (directory / "visual.html").write_text("<p>Updated visual</p>")
        assert (await client.get(stale)).status_code == 409
        assert (await client.patch(prefix, params={"path": "visual.html"}, json={"name": "new.html"})).status_code == 204
        assert (await client.get(prefix)).json()[0]["name"] == "new.html"
        assert (await client.delete(prefix, params={"path": "new.html"})).status_code == 204
        assert (await client.get(prefix)).json() == []


@pytest.mark.asyncio
async def test_attach_displayed_version_then_send_through_normal_routing(workspace):
    orch, store, factory, channel = workspace
    directory = artefacts.root(channel, setup=True)
    source = directory / "reports" / "plan.md"
    source.parent.mkdir()
    original = b"# Plan A\r\n"
    source.write_bytes(original)
    path = "reports/plan.md"
    prefix = f"/channels/{channel.channel_id}"
    app = create_app(orch, manage_lifespan=False, daemon=SimpleNamespace(token="test-token"))

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://localhost") as client:
        attach = prefix + "/artefacts/attach"
        assert (await client.post(attach, json={})).status_code == 401
        client.headers["Authorization"] = "Bearer test-token"
        preview = await client.get(prefix + "/artefacts/content", params={"path": path})
        body = {"path": path, "revision": preview.headers["x-artefact-revision"]}
        before = store.events(channel.channel_id)
        created = await client.post(attach, json=body)
        assert created.status_code == 201
        draft = created.json()
        assert draft["source"] == body
        assert draft["channel_id"] == channel.channel_id
        assert draft["message_seq"] is None
        assert store.events(channel.channel_id) == before
        assert not factory.started

        source.write_bytes(b"# Plan B\r\n")
        conflict = await client.post(attach, json=body)
        assert conflict.status_code == 409
        assert conflict.json()["error"]["code"] == "artefact_changed"
        assert "Refresh" in conflict.json()["error"]["message"]
        assert (await client.get(draft["url"])).content == original
        renamed = source.with_name("renamed.md")
        source.rename(renamed)
        assert (await client.post(attach, json=body)).status_code == 409
        assert (await client.get(draft["url"])).content == original
        renamed.unlink()

        other = orch.create_channel("other", agent_ids=["alpha"], primary_agent_id="alpha")
        attachment_id = draft["attachment_id"]
        assert (await client.post(f"/channels/{other.channel_id}/messages",
                                  json={"attachments": [attachment_id]})).status_code == 400
        sent = await client.post(prefix + "/messages", json={"text": "@beta Read the plan", "attachments": [attachment_id]})
        assert sent.status_code == 201
        assert (await client.get(draft["url"] + "/meta")).json()["message_seq"] == sent.json()["seq"]
        assert (await client.delete(draft["url"])).status_code == 400
        await eventually(lambda: len(factory.started) == 1)
        turn = factory.started[0].turn
        assert turn.agent.agent_id == "beta"
        assert Path(turn.attachments[0].path).read_bytes() == original


@pytest.mark.asyncio
async def test_artefact_snapshots_use_upload_limits_discard_and_retention(workspace, monkeypatch):
    orch, store, _, channel = workspace
    directory = artefacts.root(channel, setup=True)
    (directory / "large.md").write_bytes(b"large")
    (directory / "plan.md").write_bytes(b"plan")
    monkeypatch.setattr(orch, "settings", replace(orch.settings, attachment_max_bytes=4, attachment_channel_quota_bytes=5))
    prefix = f"/channels/{channel.channel_id}/artefacts"
    app = create_app(orch, manage_lifespan=False)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://localhost") as client:
        async def capture(path):
            preview = await client.get(prefix + "/content", params={"path": path})
            return await client.post(prefix + "/attach", json={"path": path, "revision": preview.headers["x-artefact-revision"]})

        assert (await capture("large.md")).status_code == 413
        draft = (await capture("plan.md")).json()
        assert (await capture("plan.md")).status_code == 413
        assert len(list(orch.settings.attachment_dir.iterdir())) == 1
        assert (await client.delete(draft["url"])).status_code == 204
        assert (await client.get(draft["url"])).status_code == 404
        assert (directory / "plan.md").read_bytes() == b"plan"
        retained = (await capture("plan.md")).json()
        assert orch.cleanup_attachments() == 0
        store.conn.execute("UPDATE attachments SET created_at = ? WHERE attachment_id = ?",
                           ("2020-01-01T00:00:00+00:00", retained["attachment_id"]))
        assert orch.cleanup_attachments() == 1
        assert (await client.get(retained["url"])).status_code == 404
        assert not list(orch.settings.attachment_dir.iterdir())
