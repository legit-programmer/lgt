from pathlib import Path
from types import SimpleNamespace as NS

import pytest

from lgt import cli_discovery, harnesses
from lgt.models import Agent, WorkspaceError
from tests.support import settings


def file(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("fixture")
    path.chmod(0o755)
    return str(path.absolute())


def test_explicit_path_wins_and_missing_override_does_not_fall_back(tmp_path, monkeypatch):
    explicit = file(tmp_path / "selected.exe")
    monkeypatch.setattr(cli_discovery.shutil, "which", lambda _: file(tmp_path / "path.exe"))
    assert cli_discovery.resolve_codex_binary(explicit) == explicit
    monkeypatch.setattr(cli_discovery.shutil, "which", lambda _: None)
    with pytest.raises(FileNotFoundError, match="Configured Codex"):
        cli_discovery.resolve_codex_binary(str(tmp_path / "missing.exe"))


def test_windows_npm_launcher_resolves_native_executable_without_shell(tmp_path, monkeypatch):
    monkeypatch.setattr(cli_discovery, "_WINDOWS", True)
    monkeypatch.setattr(cli_discovery.platform, "machine", lambda: "AMD64")
    launcher = file(tmp_path / "codex.cmd")
    native = file(tmp_path / "node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe")
    monkeypatch.setattr(cli_discovery.shutil, "which", lambda _: launcher)
    assert cli_discovery.resolve_codex_binary() == native
    assert cli_discovery.resolve_codex_binary(launcher) == native


def test_missing_cli_has_no_sdk_fallback(tmp_path, monkeypatch):
    monkeypatch.setattr(cli_discovery, "_WINDOWS", True)
    monkeypatch.setattr(cli_discovery.Path, "home", lambda: tmp_path)
    monkeypatch.setenv("APPDATA", str(tmp_path))
    monkeypatch.setattr(cli_discovery.shutil, "which", lambda _: None)
    with pytest.raises(FileNotFoundError, match="Install Codex"):
        cli_discovery.resolve_codex_binary()


def test_posix_install_location_without_shell_path(tmp_path, monkeypatch):
    monkeypatch.setattr(cli_discovery, "_WINDOWS", False)
    monkeypatch.setattr(cli_discovery.Path, "home", lambda: tmp_path)
    monkeypatch.setattr(cli_discovery.shutil, "which", lambda _: None)
    native = file(tmp_path / ".local/bin/codex")
    assert cli_discovery.resolve_codex_binary() == native


@pytest.mark.asyncio
async def test_rescan_switches_catalog_runs_and_skills_to_same_binary(tmp_path, monkeypatch):
    current = [file(tmp_path / "first.exe")]
    monkeypatch.setattr(harnesses, "resolve_codex_binary", lambda _: current[0])
    seen = []

    class Client:
        def __init__(self, config):
            seen.append(config.codex_bin)
        async def __aenter__(self):
            return self
        async def __aexit__(self, *_):
            pass
        async def models(self):
            return NS(data=[NS(model="fixture", display_name="Fixture", description="", is_default=True)])
        async def account(self):
            return NS(account=True)

    monkeypatch.setattr(harnesses, "AsyncCodex", Client)
    registry = harnesses.HarnessRegistry(settings(tmp_path))
    async def command(argv):
        return 0, "codex-cli 0.171.0" if argv[-1] == "--version" else "", ""
    monkeypatch.setattr(registry, "_command", command)
    await registry.scan()
    old_runner = registry.runner("codex")
    current[0] = file(tmp_path / "second.exe")
    catalog = await registry.scan()
    assert seen == [str(tmp_path / "first.exe"), current[0]]
    assert old_runner.codex_bin != current[0]
    assert registry.runner("codex").codex_bin == current[0]
    assert registry.skill_adapters["codex"].codex_bin() == current[0]
    assert next(e for e in catalog if e["harness"] == "codex")["path"] == current[0]


@pytest.mark.asyncio
async def test_catalog_reports_discovery_failure(tmp_path, monkeypatch):
    monkeypatch.setattr(harnesses, "resolve_codex_binary", lambda _: file(tmp_path / "codex.exe"))
    def fail(_):
        raise RuntimeError("incompatible protocol")
    monkeypatch.setattr(harnesses, "AsyncCodex", fail)
    registry = harnesses.HarnessRegistry(settings(tmp_path))
    async def command(argv):
        return 0, "codex-cli 0.171.0", ""
    monkeypatch.setattr(registry, "_command", command)
    catalog = await registry.scan()
    assert "incompatible protocol" in next(e for e in catalog if e["harness"] == "codex")["error"]
    with pytest.raises(WorkspaceError, match="incompatible protocol"):
        registry.models_for(Agent("a", "a", "a", "", "codex", "fixture", ""))
