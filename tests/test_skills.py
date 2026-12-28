from __future__ import annotations
import sys

import json
from dataclasses import replace
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient
from openai_codex.generated.v2_all import SkillsListResponse

from lgt.codex_adapter import _turn_input
from lgt.gateway import create_app
from lgt.harnesses import HarnessRegistry
from lgt.models import Agent, WorkspaceError
from lgt.orchestrator import Orchestrator
from lgt.skills import ClaudeSkillDiscovery, CodexSkillDiscovery, _skill, ineligibility, metadata
from lgt.store import Store
from lgt.streaming_adapter import ClaudeRunner
from tests.support import ControlledFactory, eventually, settings
from tests.test_codex_adapter import sample_turn
from tests.test_gateway import ThreadSafeStore, _with_peer
from tests.test_steering import SteerableFactory


@pytest.fixture(autouse=True)
def isolate_claude_discovery(tmp_path, monkeypatch):
    # pytest's directory may live under a real user's .claude project tree.
    # Keep installed skills outside this test's filesystem out of its catalog.
    discover = ClaudeSkillDiscovery._discover

    def within_test(self, cwd):
        skills, errors = discover(self, cwd)
        return [skill for skill in skills if Path(skill.path).is_relative_to(tmp_path)], errors

    monkeypatch.setattr(ClaudeSkillDiscovery, "_discover", within_test)


def install(root: Path, name="review", declaration="lgt:\n  required_tools: [Read]\n", **kwargs):
    path = root / name / "SKILL.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"---\nname: {name}\ndescription: |\n  Review code carefully\n{declaration}---\nRead the code.\n", encoding="utf-8")
    return _skill(name, "Review code carefully", kwargs.get("harness", "claude"), path,
                  "user", None, True, metadata(path))


class StaticDiscovery:
    def __init__(self, skills=()):
        self.skills = list(skills)

    async def discover_skills(self, cwd):
        return self.skills, []


def make_registry(tmp_path):
    registry = HarnessRegistry(settings(tmp_path / "data"))
    for entry in registry._catalog:
        if entry["harness"] in {"claude", "codex"}:
            entry["found"] = True
    registry.skill_adapters = {"claude": ClaudeSkillDiscovery(tmp_path / "home"), "codex": StaticDiscovery()}
    return registry


def test_claude_discovery_scope_plugin_settings_and_unknown_permissions(tmp_path):
    home = tmp_path / "home"
    project = tmp_path / "project"
    child = project / "child"
    child.mkdir(parents=True)
    install(home / "skills", declaration="allowed-tools: Write, Bash\n")
    local = install(child / ".claude" / "skills", name="review", declaration="")
    install(project / ".claude" / "skills", name="review")
    plugin_root = tmp_path / "plugin"
    install(plugin_root / "skills", name="write", declaration="lgt:\n  required_tools: [Write]\n")
    (home / "plugins").mkdir()
    (home / "plugins" / "installed_plugins.json").write_text(json.dumps({"version": 2, "plugins": {
        "tools@market": [{"scope": "user", "installPath": str(plugin_root)}],
        "elsewhere@market": [{"scope": "project", "projectPath": str(tmp_path / "other"), "installPath": str(plugin_root)}],
    }}))
    (home / "settings.json").write_text('{"enabledPlugins":{"tools@market":true}}')
    discovery = ClaudeSkillDiscovery(home)
    skills, errors = discovery._discover(str(child))
    assert not errors
    assert {skill.name for skill in skills} == {"review", "tools:write"}
    assert next(skill for skill in skills if skill.name == "review").path == local.path
    assert next(skill for skill in skills if skill.name == "review").required_tools is None
    plugin = next(skill for skill in skills if skill.name == "tools:write")
    assert plugin.enabled and plugin.plugin_id == "tools@market" and plugin.required_tools == ("Write",)
    (child / ".claude" / "settings.local.json").write_text('{"enabledPlugins":{"tools@market":false}}')
    skills, _ = discovery._discover(str(child))
    assert not next(skill for skill in skills if skill.name == "tools:write").enabled
    # allowed-tools is a grant, not a declaration of required permissions.
    user_skills, _ = discovery._discover(str(tmp_path / "other"))
    assert next(skill for skill in user_skills if skill.name == "review").required_tools is None


@pytest.mark.asyncio
async def test_codex_discovery_uses_native_enabled_inventory_and_provenance(tmp_path):
    skill = install(tmp_path, harness="codex")
    response = SkillsListResponse.model_validate({"data": [{"cwd": str(tmp_path), "errors": [], "skills": [{
        "name": skill.name, "description": skill.description, "path": skill.path,
        "scope": "user", "enabled": False, "pluginId": "tools@market",
    }]}]})
    calls = []
    class Client:
        def __init__(self, config):
            self._client = self
        async def __aenter__(self):
            return self
        async def __aexit__(self, *args):
            pass
        async def request(self, method, params, **kwargs):
            calls.append((method, params))
            return response
    skills, errors = await CodexSkillDiscovery(codex_bin=sys.executable, client_factory=Client).discover_skills(str(tmp_path))
    assert calls == [("skills/list", {"cwds": [str(tmp_path)], "forceReload": True})]
    assert not errors and len(skills) == 1
    assert not skills[0].enabled and skills[0].plugin_id == "tools@market"
    assert skills[0].required_tools == ("Read",)


def test_explicit_write_requirements_and_unknown_requirements(tmp_path):
    skill = install(tmp_path, declaration="lgt:\n  required_tools: [Write]\n")
    reviewer = Agent("a", "a", "A", "", "claude_code", "", "", allowed_tools=["Read", "Skill"])
    assert "Write" in ineligibility(skill, reviewer)
    assert ineligibility(skill, replace(reviewer, allowed_tools=[])) is None
    assert ineligibility(replace(skill, required_tools=None), reviewer) is None
    assert "native Skill tool" in ineligibility(replace(skill, required_tools=None), replace(reviewer, allowed_tools=["Read"]))
    assert "Requires claude" in ineligibility(skill, replace(reviewer, harness="codex"))
    assert "disabled" in ineligibility(replace(skill, enabled=False, unavailable_reason="disabled"), reviewer)


@pytest.fixture
async def workspace(tmp_path):
    registry = make_registry(tmp_path)
    skill = install(tmp_path / "home" / "skills")
    store = Store(tmp_path / "workspace.db")
    factory = ControlledFactory()
    orch = Orchestrator(store, registry.settings, factory, lambda *args: True,
                        human_id="local", harness_registry=registry)
    orch.put_agent(Agent("coder", "coder", "Coder", "", "codex", "", ""))
    orch.put_agent(Agent("reviewer", "reviewer", "Reviewer", "", "claude", "", "", allowed_tools=["Read", "Skill"]))
    orch.put_agent(Agent("editor", "editor", "Editor", "", "claude", "", "", allowed_tools=["Read", "Write", "Skill"]))
    channel = orch.create_channel("skills", agent_ids=["coder", "reviewer"], primary_agent_id="coder", cwd=str(tmp_path))
    store.set_primary_agent(channel.channel_id, "coder")
    await orch.start()
    yield orch, store, factory, channel.channel_id, skill
    await orch.close()
    store.close()


@pytest.mark.asyncio
async def test_channel_recommends_specialist_requires_selection_and_preserves_owner(workspace):
    orch, store, factory, cid, skill = workspace
    entry = (await orch.channel_skills(cid))["skills"][0]
    assert entry["status"] == "choose_agent" and entry["recommended_agent_id"] == "reviewer"
    assert entry["default_agent_id"] is None
    before = store.get_channel(cid).next_seq
    with pytest.raises(WorkspaceError, match="Requires claude"):
        await orch.invoke_skill(cid, skill.skill_id)
    assert store.get_channel(cid).next_seq == before
    await orch.invoke_skill(cid, skill.skill_id, "inspect this", "reviewer")
    await eventually(lambda: len(factory.started) == 1)
    turn = factory.started[0].turn
    assert turn.agent.agent_id == "reviewer" and turn.skills[0].skill_id == skill.skill_id
    assert json.dumps(skill.path)[1:-1] in turn.prompt and "inspect this" in turn.prompt and "native Skill tool" in turn.prompt
    assert store.get_channel(cid).primary_agent_id == "coder"
    assert next(event for event in store.events(cid) if event.kind == "routing_decision").payload["method"] == "skill"


@pytest.mark.asyncio
async def test_primary_defaults_even_when_multiple_agents_are_eligible(workspace):
    orch, store, factory, cid, skill = workspace
    orch.add_member(cid, "editor")
    before = (await orch.channel_skills(cid))["skills"][0]
    assert before["default_agent_id"] is None and before["recommended_agent_id"] is None
    assert before["status"] == "choose_agent"
    store.set_primary_agent(cid, "reviewer")
    entry = (await orch.channel_skills(cid))["skills"][0]
    assert entry["default_agent_id"] == "reviewer" and set(entry["eligible_agent_ids"]) == {"reviewer", "editor"}
    await orch.invoke_skill(cid, skill.skill_id)
    await eventually(lambda: len(factory.started) == 1)
    assert factory.started[0].turn.agent.agent_id == "reviewer"


def test_claude_commands_and_partial_malformed_installations(tmp_path):
    home = tmp_path / "home"
    install(home / "skills", name="valid")
    with pytest.raises(ValueError, match="required_tools"):
        install(home / "skills", name="invalid", declaration="lgt:\n  required_tools: Write\n")
    commands = home / "commands"
    commands.mkdir()
    (commands / "legacy.md").write_text("---\ndescription: Legacy command\n---\nDo $ARGUMENTS.")
    skills, errors = ClaudeSkillDiscovery(home)._discover(str(tmp_path))
    assert {skill.name for skill in skills} == {"valid", "legacy"}
    assert errors and "required_tools" in errors[0]


def test_duplicate_claude_plugin_names_preserve_sources_but_disable_execution(tmp_path):
    home = tmp_path / "home"
    plugin = tmp_path / "plugin"
    install(plugin / "skills", name="review")
    (home / "plugins").mkdir(parents=True)
    (home / "plugins" / "installed_plugins.json").write_text(json.dumps({"version": 2, "plugins": {
        f"tools@{market}": [{"scope": "user", "installPath": str(plugin)}] for market in ("one", "two")
    }}))
    (home / "settings.json").write_text('{"enabledPlugins":{"tools@one":true,"tools@two":true}}')
    skills, errors = ClaudeSkillDiscovery(home)._discover(str(tmp_path))
    assert not errors and len(skills) == 2
    assert len({skill.skill_id for skill in skills}) == 2
    assert all(not skill.enabled and "Multiple enabled" in skill.unavailable_reason for skill in skills)


@pytest.mark.asyncio
async def test_successful_skills_and_ordinary_work_never_coalesce(workspace):
    orch, store, factory, cid, skill = workspace
    await orch.send_message(cid, "initial work", ["reviewer"])
    await eventually(lambda: len(factory.started) == 1)
    first = await orch.invoke_skill(cid, skill.skill_id, "first invocation", "reviewer")
    second = await orch.invoke_skill(cid, skill.skill_id, "second invocation", "reviewer")
    third = await orch.send_message(cid, "ordinary follow-up", ["reviewer"])
    for index in range(3):
        factory.started[index].finish()
        await eventually(lambda: len(factory.started) == index + 2)
    assert factory.started[1].turn.delivery_seqs == (first.seq,)
    assert factory.started[2].turn.delivery_seqs == (second.seq,)
    assert factory.started[3].turn.delivery_seqs == (third.seq,)
    assert factory.started[1].turn.skills and factory.started[2].turn.skills
    assert not factory.started[3].turn.skills


@pytest.mark.asyncio
async def test_removed_queued_skill_fails_without_starting_a_harness(workspace):
    orch, store, factory, cid, skill = workspace
    await orch.send_message(cid, "initial work", ["reviewer"])
    await eventually(lambda: len(factory.started) == 1)
    await orch.invoke_skill(cid, skill.skill_id, "later", "reviewer")
    Path(skill.path).unlink()
    factory.started[0].finish()
    await eventually(lambda: len(store.list_runs(cid)) == 2 and not store.list_runs(cid, active_only=True))
    assert len(factory.started) == 1
    assert any(run.error and run.error["code"] == "skill_unavailable" for run in store.list_runs(cid))


@pytest.mark.asyncio
async def test_dm_lists_all_harnesses_but_only_its_agent_can_execute(workspace):
    orch, store, factory, cid, skill = workspace
    dm = store.get_agent("coder").dm_channel_id
    entry = (await orch.channel_skills(dm))["skills"][0]
    assert entry["status"] == "unavailable" and entry["eligible_agent_ids"] == []
    with pytest.raises(WorkspaceError, match="Requires claude"):
        await orch.invoke_skill(dm, skill.skill_id)
    with pytest.raises(WorkspaceError, match="in this conversation"):
        await orch.invoke_skill(dm, skill.skill_id, agent_id="reviewer")
    original = await orch.send_message(dm, "Keep this history")
    await eventually(lambda: len(factory.started) == 1)
    with pytest.raises(WorkspaceError, match="active runs"):
        orch.put_agent(replace(store.get_agent("coder"), harness="claude"))
    factory.started[0].finish()
    await eventually(lambda: not store.list_runs(dm, active_only=True))
    orch.put_agent(replace(store.get_agent("coder"), harness="claude"))
    await orch.invoke_skill(dm, skill.skill_id)
    await eventually(lambda: len(factory.started) == 2)
    assert factory.started[1].turn.run.session_mode == "cold"
    assert "Keep this history" in factory.started[1].turn.prompt
    assert store.get_event(dm, original.seq).payload["text"] == "Keep this history"


@pytest.mark.asyncio
async def test_permission_gate_outside_agents_raw_slashes_and_list(workspace, tmp_path):
    orch, store, factory, cid, _ = workspace
    skill = install(tmp_path / "home" / "skills", "write", "lgt:\n  required_tools: [Write]\n")
    with pytest.raises(WorkspaceError, match="Write"):
        await orch.invoke_skill(cid, skill.skill_id, agent_id="reviewer")
    with pytest.raises(WorkspaceError, match="in this conversation"):
        await orch.invoke_skill(cid, skill.skill_id, agent_id="editor")
    with pytest.raises(WorkspaceError, match="Requires claude"):
        await orch.send_message(cid, "/write")
    with pytest.raises(WorkspaceError, match="exactly one"):
        await orch.send_message(cid, "/write", ["coder", "reviewer"])
    notice = await orch.send_message(cid, "/list")
    assert notice.kind == "system" and notice.payload["code"] == "skills_list"
    assert not factory.started
    orch.add_member(cid, "editor")
    await orch.send_message(cid, "/write update it", ["editor"])
    await eventually(lambda: len(factory.started) == 1)
    assert factory.started[0].turn.agent.agent_id == "editor"
    assert store.get_channel(cid).primary_agent_id == "coder"


@pytest.mark.asyncio
async def test_queue_revalidates_requirements_and_keeps_skills_separate(workspace):
    orch, store, factory, cid, skill = workspace
    await orch.send_message(cid, "Ordinary work", ["reviewer"])
    await eventually(lambda: len(factory.started) == 1)
    await orch.invoke_skill(cid, skill.skill_id, "first", "reviewer")
    await orch.invoke_skill(cid, skill.skill_id, "second", "reviewer")
    Path(skill.path).write_text("---\nname: review\nlgt:\n  required_tools: [Write]\n---\nWrite something.")
    factory.started[0].finish()
    await eventually(lambda: len(store.list_runs(cid)) == 3 and not store.list_runs(cid, active_only=True))
    assert len(factory.started) == 1
    failures = [event for event in store.events(cid) if event.kind == "run_status" and event.payload["status"] == "failed"]
    assert len(failures) == 2 and all(event.payload["error"]["code"] == "skill_unavailable" for event in failures)
    assert all(event.payload["skill"]["skill_id"] == skill.skill_id for event in failures)


@pytest.mark.asyncio
async def test_same_named_installations_need_explicit_source_and_partial_errors(workspace):
    orch, store, factory, cid, skill = workspace
    codex = replace(skill, skill_id="codex-installation", harness="codex")
    orch.harness_registry.skill_adapters["codex"] = StaticDiscovery([codex])
    catalog = await orch.channel_skills(cid)
    assert len(catalog["skills"]) == 2
    with pytest.raises(WorkspaceError, match="ambiguous"):
        await orch.send_message(cid, "/review")
    await orch.send_message(cid, "/codex:review")
    await eventually(lambda: len(factory.started) == 1)
    assert factory.started[0].turn.skills[0].harness == "codex"
    class Broken:
        async def discover_skills(self, cwd):
            raise RuntimeError("inventory unavailable")
    orch.harness_registry.skill_adapters["codex"] = Broken()
    catalog = await orch.channel_skills(cid)
    assert len(catalog["skills"]) == 1 and catalog["errors"][0]["harness"] == "codex"


def test_native_codex_input_and_claude_runtime_denials(tmp_path):
    skill = install(tmp_path, harness="codex")
    turn = replace(sample_turn(tmp_path), skills=(skill,))
    inputs = _turn_input(turn)
    assert inputs[1].name == skill.name and inputs[1].path == skill.path
    runner = ClaudeRunner(("claude",), tool_output_cap=100, line_limit=1000,
                          cancel_grace_seconds=.1, log_dir=tmp_path)
    terminal = runner.translate({"type": "result", "is_error": False,
                                 "permission_denials": [{"tool_name": "Write"}]})[-1]
    assert terminal.kind == "run_finished" and not terminal.data["ok"]
    assert terminal.data["error"]["code"] == "permission"


@pytest.mark.asyncio
async def test_runtime_permission_failure_keeps_invocation_for_explicit_recovery(workspace):
    orch, store, factory, cid, skill = workspace
    await orch.invoke_skill(cid, skill.skill_id, "my arguments", "reviewer")
    await eventually(lambda: len(factory.started) == 1)
    factory.started[0].emit("run_finished", ok=False, error={"code": "permission", "message": "Write was denied"})
    await eventually(lambda: not store.list_runs(cid, active_only=True))
    failed = next(event for event in reversed(store.events(cid)) if event.kind == "run_status")
    assert failed.payload["error"]["code"] == "permission"
    assert failed.payload["skill"]["arguments"] == "my arguments"
    assert store.get_channel(cid).primary_agent_id == "coder"


def test_skill_http_contract_validates_sources_and_targets(tmp_path):
    registry = make_registry(tmp_path)
    skill = install(tmp_path / "home" / "skills")
    store = ThreadSafeStore(tmp_path / "http.db")
    orch = Orchestrator(store, registry.settings, ControlledFactory(), lambda *args: True,
                        human_id="local", harness_registry=registry)
    orch.put_agent(Agent("a", "a", "A", "", "claude", "", "", allowed_tools=["Read", "Skill"]))
    cid = store.get_agent("a").dm_channel_id
    orch._pump = lambda *args: None
    with TestClient(_with_peer(create_app(orch)), base_url="http://127.0.0.1") as client:
        assert client.get(f"/channels/{cid}/skills").json()["skills"][0]["default_agent_id"] == "a"
        assert client.get("/channels/missing/skills").status_code == 404
        for body in ({}, {"skill_id": skill.skill_id, "path": skill.path}, {"skill_id": skill.skill_id, "reply_selection": "x"}):
            assert client.post(f"/channels/{cid}/skills/invoke", json=body).status_code == 422
        assert client.post(f"/channels/{cid}/skills/invoke", json={"skill_id": "forged"}).status_code == 400
        response = client.post(f"/channels/{cid}/skills/invoke", json={"skill_id": skill.skill_id, "arguments": "test"})
        assert response.status_code == 201 and response.json()["payload"]["skill"]["harness"] == "claude"
    store.close()


@pytest.fixture
async def skill_gateway(tmp_path):
    registry = make_registry(tmp_path)
    skill = install(tmp_path / "mock-skills", harness="codex")
    registry.skill_adapters["codex"] = StaticDiscovery([skill])
    store = Store(tmp_path / "db.sqlite")
    factory = SteerableFactory()
    orch = Orchestrator(store, registry.settings, factory, lambda *_: True,
                        human_id="local", harness_registry=registry)
    orch.put_agent(Agent("a", "a", "A", "", "codex", "", ""))
    app = create_app(orch)
    try:
        async with app.router.lifespan_context(app):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                         base_url="http://127.0.0.1") as client:
                yield client, orch, factory, skill
    finally:
        store.close()


async def send_http_message(client, path, message):
    response = await client.post(f"{path}/messages", json={"text": message})
    return response.raise_for_status().json()["seq"]


@pytest.mark.parametrize("focus", [True, False], ids=["focus-on", "focus-off"])
@pytest.mark.parametrize("action", ["deliver", "cancel", "steer"])
async def test_queued_dm_skill_leaves_later_message_for_delivery(skill_gateway, focus, action):
    client, orch, factory, skill = skill_gateway
    cid = orch.store.get_agent("a").dm_channel_id
    path = f"/channels/{cid}"
    (await client.patch(path, json={"focus_mode": focus})).raise_for_status()
    await send_http_message(client, path, "Write an outline.")
    await eventually(lambda: len(factory.started) == 1)
    # Place ordinary history before the queue boundary in either Focus mode.
    factory.started[0].emit("message", text="Outline draft is ready.")
    factory.started[0].emit("turn_completed")
    await eventually(lambda: any(e.payload.get("text") == "Outline draft is ready."
                                 for e in orch.store.events(cid)))
    skill_seq = await send_http_message(client, path, "/review the outline")
    followup_text = "Prepare a glossary."
    followup = await send_http_message(client, path, followup_text)
    before = (await client.get(f"{path}/queue")).raise_for_status().json()
    assert [(item["event_seq"], item["steerable"]) for item in before] == [(skill_seq, False), (followup, True)]

    factory.started[0].finish("Outline is complete.")
    await eventually(lambda: len(factory.started) == 2)
    runner = factory.started[1]
    turn = runner.turn
    await eventually(lambda: orch.store.get_run(turn.run.run_id).status == "running")
    [pending] = (await client.get(f"{path}/queue")).raise_for_status().json()
    assert pending == before[1]
    assert turn.delivery_seqs == (skill_seq,) and turn.skills == (skill,)
    assert "[local] /review the outline" in turn.prompt
    assert turn.run.session_mode == ("resume" if focus else "cold")
    if not focus:
        assert turn.prompt.index("Write an outline.") < turn.prompt.index("Outline draft is ready.")
        assert turn.prompt.index("Outline draft is ready.") < turn.prompt.index("/review the outline")
        assert turn.prompt.index("/review the outline") < turn.prompt.index("Outline is complete.")

    if action == "cancel":
        cancelled = await client.post(f"{path}/messages/{followup}/cancel")
        assert cancelled.raise_for_status().json()["payload"]["retracted"] is True
    elif action == "steer":
        steered = await client.post(f"{path}/messages/{followup}/steer")
        receipt = steered.raise_for_status().json()
        assert receipt["payload"]["run_id"] == turn.run.run_id
        rejected = await client.post(f"{path}/messages/{followup}/steer")
        assert rejected.status_code == 400
        [(prompt, attachments)] = runner.steered
        assert prompt.count(followup_text) == 1 and attachments == ()

    runner.finish("Review complete.")
    if action != "deliver":
        await eventually(lambda: not orch.store.list_runs(cid, active_only=True))
        assert len(factory.started) == 2
        next_seq = await send_http_message(client, path, "Write a summary.")
    else:
        next_seq = followup
    await eventually(lambda: len(factory.started) == 3)
    next_turn = factory.started[-1].turn
    assert next_turn.delivery_seqs == (next_seq,) and not next_turn.skills
    assert next_turn.run.session_mode == ("resume" if focus else "cold")
    expected = int(action == "deliver" or (action == "steer" and not focus))
    # Quiet rebuilds still show accepted steering in its original place in history.
    assert followup_text not in turn.prompt
    assert turn.run.delta_end_seq == followup - 1
    assert next_turn.prompt.count(followup_text) == expected
    assert (await client.get(f"{path}/queue")).raise_for_status().json() == []
    if not focus:
        assert "Outline is complete." in next_turn.prompt and "Review complete." in next_turn.prompt
    if action == "deliver" and focus:
        assert next_turn.run.delta_start_seq == followup
        assert orch.store.get_session("a", cid).last_seen_seq < followup


async def test_dm_skill_boundary_preserves_edits_and_earlier_steering(skill_gateway):
    client, orch, factory, _ = skill_gateway
    cid = orch.store.get_agent("a").dm_channel_id
    path = f"/channels/{cid}"
    (await client.patch(path, json={"focus_mode": True})).raise_for_status()
    await send_http_message(client, path, "Write an outline.")
    await eventually(lambda: len(factory.started) == 1)
    ordinary = await send_http_message(client, path, "Draft an introduction.")
    steered = await send_http_message(client, path, "Use a plain style.")
    skill_seq = await send_http_message(client, path, "/review the outline")
    followup = await send_http_message(client, path, "Prepare a glossary.")
    receipt = await client.post(f"{path}/messages/{steered}/steer")
    assert receipt.raise_for_status().json()["seq"] > followup
    amended = "Draft two introductions."
    edit = await client.patch(f"{path}/messages/{ordinary}", json={"text": amended})
    assert edit.raise_for_status().json()["seq"] > followup

    for index in range(3):
        factory.started[index].finish()
        await eventually(lambda: len(factory.started) == index + 2)
    ordinary_turn, skill_turn, followup_turn = (runner.turn for runner in factory.started[1:])
    assert [turn.delivery_seqs for turn in (ordinary_turn, skill_turn, followup_turn)] == [
        (ordinary,), (skill_seq,), (followup,),
    ]
    assert ordinary_turn.run.session_mode == "resume"
    assert amended in ordinary_turn.prompt and "Draft an introduction." not in ordinary_turn.prompt
    assert "Use a plain style." not in ordinary_turn.prompt
    assert "/review the outline" not in ordinary_turn.prompt and "Prepare a glossary." not in ordinary_turn.prompt
    assert "/review the outline" in skill_turn.prompt and "Prepare a glossary." not in skill_turn.prompt
    assert "Prepare a glossary." in followup_turn.prompt


async def test_cold_dm_skill_keeps_prior_output_and_skips_checkpoint_covering_pending_work(skill_gateway):
    client, orch, factory, _ = skill_gateway
    cid = orch.store.get_agent("a").dm_channel_id
    path = f"/channels/{cid}"
    (await client.patch(path, json={"focus_mode": True})).raise_for_status()
    initial = await send_http_message(client, path, "Write an outline.")
    await eventually(lambda: len(factory.started) == 1)
    await send_http_message(client, path, "/review the outline")
    followup = await send_http_message(client, path, "Prepare a glossary.")
    edit = await client.patch(f"{path}/messages/{initial}", json={"text": "Write a short outline."})
    edit_seq = edit.raise_for_status().json()["seq"]
    # An older checkpoint may already cover the still-queued request.
    chain_id = orch.store.get_event(cid, initial).chain_id
    await orch._call(cid, lambda: orch.store.append_event(cid, "context_checkpoint", "system", "summarizer", {
        "covers_through_seq": followup, "edits_through_seq": edit_seq, "summary": "Prepare a glossary.",
    }, chain_id=chain_id))

    factory.started[0].finish("Outline is complete.")
    await eventually(lambda: len(factory.started) == 2)
    turn = factory.started[1].turn
    assert turn.run.session_mode == "cold"
    assert "Prepare a glossary." not in turn.prompt
    assert "Write a short outline." in turn.prompt and "Outline is complete." in turn.prompt


async def test_channel_skill_still_uses_explicit_assignments(skill_gateway, tmp_path):
    client, orch, factory, skill = skill_gateway
    cid = orch.create_channel("Review", agent_ids=["a"], primary_agent_id="a", cwd=str(tmp_path)).channel_id
    path = f"/channels/{cid}"
    (await client.patch(path, json={"focus_mode": True})).raise_for_status()
    await send_http_message(client, path, "Write an outline.")
    await eventually(lambda: len(factory.started) == 1)
    invocation = await client.post(f"{path}/skills/invoke", json={"skill_id": skill.skill_id, "arguments": "outline"})
    skill_seq = invocation.raise_for_status().json()["seq"]
    text = "Prepare a glossary."
    followup = await send_http_message(client, path, text)
    for index in range(2):
        factory.started[index].finish()
        await eventually(lambda: len(factory.started) == index + 2)
    skill_turn, ordinary_turn = (runner.turn for runner in factory.started[1:])
    for turn, seq, assigned_text in [(skill_turn, skill_seq, "/review outline"), (ordinary_turn, followup, text)]:
        assert turn.run.session_mode == "resume"
        routing = json.loads(turn.prompt.split("</channel_routing>")[0].splitlines()[-1])
        [assignment] = routing["assigned_messages"]
        assert (assignment["seq"], assignment["text"]) == (seq, assigned_text)
    assert text in skill_turn.prompt.split("</channel_routing>")[1]


@pytest.mark.parametrize("focus", [True, False], ids=["focus-on", "focus-off"])
async def test_dm_boundary_follows_the_focus_chosen_for_the_turn(skill_gateway, monkeypatch, focus):
    client, orch, factory, _ = skill_gateway
    cid = orch.store.get_agent("a").dm_channel_id
    path = f"/channels/{cid}"
    # Everything can choose Focus mode for its own turns without changing the DM.
    (await client.patch(path, json={"focus_mode": not focus})).raise_for_status()
    monkeypatch.setattr(orch.everything, "focus_for", lambda *_: focus)
    await send_http_message(client, path, "Write an outline.")
    await eventually(lambda: len(factory.started) == 1)
    await send_http_message(client, path, "/review the outline")
    followup = await send_http_message(client, path, "Prepare a glossary.")
    notice = "@chief stopped a's turn"
    chain_id = orch.store.get_event(cid, followup).chain_id
    await orch._call(cid, lambda: orch.store.append_event(cid, "system", "system", "system", {"text": notice},
                                                          chain_id=chain_id))

    for index in range(2):
        factory.started[index].finish()
        await eventually(lambda: len(factory.started) == index + 2)
    skill_turn, followup_turn = (runner.turn for runner in factory.started[1:])
    assert "Prepare a glossary." not in skill_turn.prompt and followup_turn.delivery_seqs == (followup,)
    assert followup_turn.run.session_mode == ("resume" if focus else "cold")
    # A Focus turn leaves later notices to the next resume; a quiet one rebuilds them every time.
    assert [turn.prompt.count(notice) for turn in (skill_turn, followup_turn)] == [0 if focus else 1, 1]
