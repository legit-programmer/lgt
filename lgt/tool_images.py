"""Find base64 images inside harness tool results and lift them out.

Tool results can carry screenshots as base64 content blocks: MCP's
``{"type": "image", "data": ..., "mimeType": ...}`` and Anthropic's
``{"type": "image", "source": {"type": "base64", ...}}``. Some MCP servers
also wrap their whole result in a JSON string inside a text block. Left in
place, the base64 floods tool output and can push one stdout line past
``ndjson_line_limit``. This module swaps each image for a short reference
and hands the bytes to a callback, so the backend can store them as
attachments and the UI can show them.

It is imported both as ``lgt.tool_images`` and, by ``sdk_host.py`` when it
runs as a script, as a top-level module, so it depends on the stdlib only.
"""

from __future__ import annotations

import base64
import binascii
import json
import re
from typing import Any, Callable

IMAGE_TYPES = frozenset({"image/png", "image/jpeg", "image/gif", "image/webp"})

# sdk_host.py replaces oversized images with this marker in the block's own
# ``data`` field, which survives the SDK's typed parsing of notifications.
SPOOL_PREFIX = "lgt-spool:"
SPOOL_NAME = re.compile(r"[A-Za-z0-9_-]{1,64}\.(png|jpg|gif|webp)")

_SIGNATURES = (
    (b"\x89PNG\r\n\x1a\n", "image/png"),
    (b"\xff\xd8\xff", "image/jpeg"),
    (b"GIF87a", "image/gif"),
    (b"GIF89a", "image/gif"),
)
EXTENSIONS = {"image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp"}


def sniff(data: bytes) -> str | None:
    """The image type from the file's own signature; declared types are not trusted."""
    for signature, media_type in _SIGNATURES:
        if data.startswith(signature):
            return media_type
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def _encoded(node: dict[str, Any]) -> str | None:
    """The base64 payload (or spool marker) of an image block, if ``node`` is one."""
    if node.get("type") != "image":
        return None
    if isinstance(node.get("data"), str):
        return node["data"]
    source = node.get("source")
    if isinstance(source, dict) and source.get("type") == "base64" and isinstance(source.get("data"), str):
        return source["data"]
    return None


def replace_images(value: Any, replace: Callable[[str], Any]) -> tuple[Any, bool]:
    """Return ``value`` with every image block replaced by ``replace(encoded)``.

    The callback gets the block's base64 text (or spool marker) and returns
    what goes in its place. JSON documents embedded in strings are searched
    too and re-encoded only when something changed.
    """
    if isinstance(value, dict):
        encoded = _encoded(value)
        if encoded is not None:
            return replace(encoded), True
        if value.get("type") == "imageGeneration" and isinstance(value.get("result"), str) and value["result"]:
            # Codex image generation keeps the picture as a bare base64 string in
            # a typed item, so only that field changes: to the spool marker, or
            # to the placeholder's text.
            block = replace(value["result"])
            text = block.get("data") if block.get("type") == "image" else block.get("text", "")
            return {**value, "result": text}, True
        changed = False
        result = {}
        for key, item in value.items():
            result[key], hit = replace_images(item, replace)
            changed = changed or hit
        return (result, True) if changed else (value, False)
    if isinstance(value, list):
        changed = False
        items = []
        for item in value:
            new, hit = replace_images(item, replace)
            items.append(new)
            changed = changed or hit
        return (items, True) if changed else (value, False)
    if isinstance(value, str) and '"image"' in value and value.lstrip()[:1] in ("{", "["):
        try:
            parsed = json.loads(value)
        except ValueError:
            return value, False
        new, hit = replace_images(parsed, replace)
        return (json.dumps(new, ensure_ascii=False), True) if hit else (value, False)
    return value, False


def decode(encoded: str, max_bytes: int) -> bytes | None:
    """Decode base64 image data, or None if it is invalid, too large or not an image."""
    if len(encoded) > (max_bytes // 3 + 1) * 4 + 4:
        return None
    try:
        data = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        return None
    return data if sniff(data) else None


def placeholder(media_type: str | None, size: int | None) -> dict[str, str]:
    """The text block left where an image was, so the tool output still says one was there."""
    detail = ", ".join(part for part in (media_type, f"{size // 1024} KB" if size else None) if part)
    return {"type": "text", "text": f"[image{': ' + detail if detail else ''}]"}
