from __future__ import annotations

from fastapi.testclient import TestClient

from lgt.gateway import create_app
from lgt.harnesses import HarnessRegistry, _model
from lgt.orchestrator import Orchestrator
from tests.support import ControlledFactory, settings
from tests.test_gateway import ThreadSafeStore, _with_peer


def registry(tmp_path, *, codex_found: bool = True):
    result = HarnessRegistry(settings(tmp_path))
    for entry in result._catalog:
        if entry["harness"] == "codex":
            entry["found"] = codex_found
            entry["models"] = [_model("gpt-one", "GPT One", True), _model("gpt-two", "GPT Two")]
        elif entry["harness"] == "claude":
            entry["found"] = True
    return result


def test_checkpoint_summarizer_defaults_validates_persists_and_broadcasts(tmp_path):
    store = ThreadSafeStore(tmp_path / "settings.db")
    orch = Orchestrator(store, settings(tmp_path), ControlledFactory(), lambda *args: True,
                        human_id="local", harness_registry=registry(tmp_path))
    frames = []
    orch.bus.publish = frames.append
    with TestClient(_with_peer(create_app(orch, manage_lifespan=False)), base_url="http://127.0.0.1") as client:
        current = client.get("/workspace/settings").json()
        assert current["checkpoint_summarizer"] == {
            "harness": "claude", "model": None, "default_models": {"claude": "haiku", "codex": None}}
        assert current["checkpoints"] == {"default_mode": "deferred", "threshold_chars": 100000,
                                          "tail_chars": 25000, "summary_chars": 10000}

        for body in ({}, {"checkpoint_summarizer": {"harness": "gemini"}},
                     {"checkpoint_summarizer": {"harness": "codex", "model": ""}},
                     {"checkpoint_summarizer": {"harness": "codex"}, "extra": True}):
            assert client.patch("/workspace/settings", json=body).status_code == 422
        rejected = client.patch("/workspace/settings",
                                json={"checkpoint_summarizer": {"harness": "codex", "model": "unknown"}})
        assert rejected.status_code == 400
        assert frames == []

        saved = client.patch("/workspace/settings",
                             json={"checkpoint_summarizer": {"harness": "codex", "model": "gpt-two"}})
        assert saved.status_code == 200
        assert saved.json()["checkpoint_summarizer"]["harness"] == "codex"
        assert saved.json()["checkpoint_summarizer"]["model"] == "gpt-two"
        assert frames == [{"type": "workspace_settings", **saved.json()}]

    reopened = Orchestrator(store, settings(tmp_path), ControlledFactory(), lambda *args: True,
                            human_id="local", harness_registry=registry(tmp_path))
    assert reopened.checkpoint_summarizer() == {"harness": "codex", "model": "gpt-two"}
    snapshot = reopened.snapshot_frames(set())
    assert {"type": "workspace_settings", **reopened.workspace_settings()} in snapshot
    store.close()


def test_a_missing_cli_cannot_be_selected(tmp_path):
    store = ThreadSafeStore(tmp_path / "missing.db")
    orch = Orchestrator(store, settings(tmp_path), ControlledFactory(), lambda *args: True,
                        human_id="local", harness_registry=registry(tmp_path, codex_found=False))
    with TestClient(_with_peer(create_app(orch, manage_lifespan=False)), base_url="http://127.0.0.1") as client:
        response = client.patch("/workspace/settings", json={"checkpoint_summarizer": {"harness": "codex"}})
        assert response.status_code == 400
        assert "not installed" in response.json()["error"]["message"]
        assert client.patch("/workspace/settings",
                            json={"checkpoint_summarizer": {"harness": "claude", "model": None}}).status_code == 200
    store.close()
