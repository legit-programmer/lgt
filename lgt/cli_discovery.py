"""Find user-installed Codex without falling back to the SDK runtime."""

from __future__ import annotations

import os
import platform
import shutil
from pathlib import Path

_WINDOWS = os.name == "nt"

def _executable(path: Path) -> str | None:
    if not path.is_file():
        return None
    if not _WINDOWS:
        return str(path.absolute()) if os.access(path, os.X_OK) else None
    if path.suffix.lower() == ".exe":
        return str(path.absolute())
    if path.name.lower() not in {"codex", "codex.cmd", "codex.ps1"}:
        return None
    # npm installs launchers beside node_modules. Resolve only the known
    # package layout, never interpret a cmd/PowerShell script as shell code.
    arch = "arm64" if platform.machine().lower() in {"arm64", "aarch64"} else "x64"
    target = "aarch64" if arch == "arm64" else "x86_64"
    package = path.parent / "node_modules/@openai/codex"
    candidates = [
        package / f"node_modules/@openai/codex-win32-{arch}/vendor/{target}-pc-windows-msvc/bin/codex.exe",
        package / f"node_modules/@openai/codex-win32-{arch}/vendor/{target}-pc-windows-msvc/codex/codex.exe",
        package / f"vendor/{target}-pc-windows-msvc/codex/codex.exe",
    ]
    return next((str(p.absolute()) for p in candidates if p.is_file()), None)


def resolve_codex_binary(override: str | None = None) -> str:
    """Explicit configuration wins; otherwise search PATH and install locations."""
    if override is not None:
        path = Path(override).expanduser()
        found = _executable(path) or _executable(Path(shutil.which(override) or path))
        if found:
            return found
        raise FileNotFoundError(f"Configured Codex executable was not found: {override}")
    located = shutil.which("codex")
    if located and (found := _executable(Path(located))):
        return found
    home = Path.home()
    directories = [home / ".local/bin", home / ".cargo/bin"]
    if _WINDOWS:
        if os.environ.get("APPDATA"):
            directories.append(Path(os.environ["APPDATA"]) / "npm")
        directories.append(home / "scoop/shims")
        names = ["codex.exe", "codex.cmd"]
    else:
        directories += [Path("/opt/homebrew/bin"), Path("/usr/local/bin"), home / ".volta/bin",
                        home / ".nvm/current/bin", home / ".fnm/aliases/default/bin"]
        names = ["codex"]
    for directory in directories:
        for name in names:
            if found := _executable(directory / name):
                return found
    raise FileNotFoundError("Codex CLI was not found. Install Codex, add it to PATH, or set codex_bin; then rescan.")
