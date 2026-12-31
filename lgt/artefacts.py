"""Channel-scoped, filesystem-backed artefacts. No database catalogue."""
from __future__ import annotations

import hashlib
import json
import os
import stat
from datetime import datetime, timezone
from pathlib import Path
import re
from typing import Any

from .attachments import AttachmentTooLarge
from .models import Channel, WorkspaceError

TYPES = {".md": "markdown", ".markdown": "markdown", ".html": "html", ".htm": "html", ".pdf": "pdf"}
MEDIA_TYPES = {"markdown": "text/markdown", "html": "text/html", "pdf": "application/pdf"}
MAX_BYTES = 32 * 1024 * 1024


class ArtefactChanged(WorkspaceError):
    def __init__(self) -> None:
        super().__init__("This artefact changed or moved. Refresh the viewer to see the current version.")


def root(channel: Channel, *, setup: bool = False) -> Path:
    cwd = Path(channel.cwd).resolve()
    directory = cwd
    for part in (".lgt", "artefacts", channel.channel_id):
        if not part or Path(part).name != part or part in {".", ".."}:
            raise WorkspaceError("Invalid artefact directory")
        directory = directory / part
        if directory.is_symlink():
            raise WorkspaceError("Artefact directories cannot be symbolic links")
        if setup:
            directory.mkdir(exist_ok=True, parents=True)
    return directory


def path_for(channel: Channel, name: str, *, existing: bool = True) -> Path:
    directory = root(channel)
    relative = Path(name)
    if (not name or relative.is_absolute() or ".." in relative.parts or "\\" in name
            or ":" in name or any(ord(char) < 32 for char in name)
            or relative.suffix.lower() not in TYPES):
        raise WorkspaceError("Choose a Markdown, HTML or PDF file inside this channel's artefact folder")
    path = directory
    for part in relative.parts:
        path = path / part
        if path.is_symlink():
            raise WorkspaceError("Symbolic links are not artefacts")
    if not path.resolve().is_relative_to(directory.resolve()):
        raise WorkspaceError("Artefact is outside this channel's folder")
    if existing and not path.is_file():
        raise KeyError(name)
    return path


def describe(channel: Channel, name: str) -> dict[str, Any]:
    path = path_for(channel, name)
    return _metadata(path, name, path.stat())


def _stamp(info: os.stat_result) -> tuple[int, ...]:
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def _same_file(opened: os.stat_result, info: os.stat_result) -> bool:
    """Compare an open file with its path's stat, leaving out st_ctime.

    On Windows a path's st_ctime is the creation time, but an open file's is the
    last change, so they differ as soon as a file changes after it was created.
    """
    return _stamp(opened)[:-1] == _stamp(info)[:-1]


def _metadata(path: Path, name: str, info: os.stat_result) -> dict[str, Any]:
    stamp = repr((str(path), _stamp(info))).encode()
    return {"name": path.name, "path": name, "kind": TYPES[path.suffix.lower()],
            "size_bytes": info.st_size, "revision": hashlib.sha256(stamp).hexdigest()[:16],
            "modified_at": datetime.fromtimestamp(info.st_mtime, timezone.utc).isoformat(timespec="microseconds")}


def listing(channel: Channel) -> list[dict[str, Any]]:
    directory = root(channel)
    result = []
    for parent, dirs, files in os.walk(directory, followlinks=False):
        dirs[:] = [d for d in dirs if not (Path(parent) / d).is_symlink()]
        for filename in files:
            path = Path(parent) / filename
            if path.suffix.lower() not in TYPES or path.is_symlink():
                continue
            try:
                result.append(describe(channel, path.relative_to(directory).as_posix()))
            except (OSError, KeyError, WorkspaceError):
                continue  # An external edit may race the directory scan.
    result.sort(key=lambda item: item["path"].casefold())
    result.sort(key=lambda item: item["modified_at"], reverse=True)  # Newest first; stable, so ties stay alphabetical.
    return result


def read(channel: Channel, name: str, *, revision: str | None = None,
         attachment_limit: int | None = None) -> tuple[dict[str, Any], bytes]:
    """Read one stable revision and identify the exact bytes returned to the viewer."""
    limit = MAX_BYTES if attachment_limit is None else min(MAX_BYTES, attachment_limit)
    try:
        path = path_for(channel, name)
        info = path.stat()
    except (FileNotFoundError, KeyError) as error:
        if revision is not None:
            raise ArtefactChanged() from error
        raise KeyError(name) from error
    metadata = _metadata(path, name, info)
    if revision is not None and not revision.startswith(metadata["revision"] + "."):
        raise ArtefactChanged()
    try:
        with path.open("rb") as stream:
            opened = os.fstat(stream.fileno())
            if not stat.S_ISREG(opened.st_mode) or not _same_file(opened, info):
                raise ArtefactChanged()
            data = stream.read(limit + 1)
            if not _same_file(os.fstat(stream.fileno()), info):
                raise ArtefactChanged()
        if _stamp(path_for(channel, name).stat()) != _stamp(info):
            raise ArtefactChanged()
    except (FileNotFoundError, IsADirectoryError, KeyError) as error:
        raise ArtefactChanged() from error
    if len(data) > limit:
        if attachment_limit is not None and limit == attachment_limit:
            raise AttachmentTooLarge(f"attachment exceeds the {limit}-byte limit")
        raise WorkspaceError("Artefact exceeds the 32 MiB preview limit")
    metadata["revision"] += "." + hashlib.sha256(data).hexdigest()
    if revision is not None and metadata["revision"] != revision:
        raise ArtefactChanged()
    return metadata, data


# A block that ends a message: it starts a line, its body holds no other fence,
# and nothing but whitespace follows it.
_TRAILING = re.compile(r"(?:\A|\n)[ \t]*```lgt-artefact[ \t]*\n((?:(?!```).)*?)\n[ \t]*```\s*\Z", re.DOTALL)


def announcement(text: str) -> dict[str, str] | None:
    # A complete control message only; examples embedded in prose cannot activate it.
    match = re.fullmatch(r"\s*```lgt-artefact\s*\n(.*?)\n```\s*", text, re.DOTALL)
    if not match:
        return None
    return _parse(match[1])


def split_announcement(text: str) -> tuple[str, dict[str, str] | None]:
    """Split an announcement off a message: ``(prose, announcement)``, or ``(text, None)``.

    The block may be the whole message or end it, after the agent's reply.
    A block quoted mid-message, indented in a blockquote, or inside another
    code fence never activates.
    """
    whole = announcement(text)
    if whole is not None:
        return "", whole
    match = _TRAILING.search(text)
    if not match or text[:match.start()].count("```") % 2:
        return text, None
    return text[:match.start()].rstrip(), _parse(match[1])


def _parse(body: str) -> dict[str, str]:
    try:
        value = json.loads(body)
    except ValueError as error:
        raise WorkspaceError("Invalid lgt-artefact JSON") from error
    if (not isinstance(value, dict) or set(value) != {"name", "path"}
            or any(not isinstance(value[k], str) or not value[k].strip() for k in value)):
        raise WorkspaceError("Artefact announcement requires name and path")
    return value


def announced_file(channel: Channel, value: dict[str, str]) -> dict[str, Any]:
    directory = root(channel)
    candidate = Path(value["path"])
    if candidate.is_absolute():
        try:
            name = candidate.relative_to(directory).as_posix()
        except ValueError as error:
            raise WorkspaceError("Save the artefact inside this channel's artefact folder") from error
    else:
        name = value["path"]
    metadata = describe(channel, name)
    if value["name"] != metadata["name"]:
        raise WorkspaceError("Artefact name must match its filename")
    return metadata


def instructions(channel: Channel) -> str:
    directory = root(channel, setup=True)
    announce = (
        "After EVERY creation or update, announce it with this exact block, either as a message of its own "
        "or as the very last thing in a message (nothing after it):\n"
        if channel.focus_mode else
        "When your completed result is an artefact, end your final reply with this exact block, after any summary "
        "(nothing after it). Finish all work before this reply; omit intermediate announcements:\n"
    )
    return ("\n<lgt_artefacts>\n"
            f"The backend has prepared your artefact directory: {json.dumps(str(directory))}.\n"
            "Use artefacts for substantial plans, handoffs, documents and visualisations; keep normal replies in chat. "
            "Save Markdown (.md), self-contained HTML (.html, embedded CSS/JavaScript), or PDF (.pdf) here. "
            "HTML may load external HTTPS libraries, fonts and images. Never put credentials or secrets in artefacts, "
            "access Lgt/Tauri APIs, or attempt to access or modify the filesystem from a visualisation. "
            "HTML runs isolated: no parent access, storage, fetch/WebSockets, forms, popups or nested frames. "
            "Use script tags for external libraries and embed data. Finish writing before announcing. "
            + announce +
            '```lgt-artefact\n{"name":"plan.md","path":"plan.md"}\n```\n'
            "Use the actual filename and a path relative to the artefact directory (or its absolute path). "
            + ("Announce each file separately. " if channel.focus_mode else
               "Announce the main completed file; other files remain available in the Artefacts panel. ")
            + "Do not move files from other channels.\n</lgt_artefacts>\n")
