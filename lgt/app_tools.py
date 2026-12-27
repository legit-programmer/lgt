"""The two tools Everything uses in the person's connected apps.

Everything gets no shell and no files, so its CLI is given this small MCP server and nothing
else. Lgt answers it itself: a look-up runs at once in a Composio session that can only read,
and a change is only written down, for the person to approve on a card under the reply.
See kb/topics/backend/connections.md.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import TYPE_CHECKING, Any

from .models import WorkspaceError, new_id

if TYPE_CHECKING:
    from .connections import Connections

FIND, USE = "find_app_tools", "use_app_tool"
#: The names a CLI shows them under, for the ones that need an exact list.
TOOL_NAMES = (FIND, USE)
#: Longest answer one call gives the model, and longest single text inside it, such as a mail's body.
ANSWER_CHARS = 40_000
TEXT_CHARS = 12_000
MAX_CHANGES = 5
MAX_ARGUMENT_CHARS = 100_000

_PROTOCOLS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")
_TOOLS = [
    {"name": FIND,
     "description": "Find tools of the person's connected apps for what you want to do. Returns each tool's name, "
                    "what it does and the arguments it takes. Call this before use_app_tool.",
     "inputSchema": {"type": "object", "required": ["task"], "properties": {
         "task": {"type": "string", "description": "One thing to do in one app, such as 'search Gmail for mail from a person'"}}},
     "annotations": {"readOnlyHint": True}},
    {"name": USE,
     "description": "Use one tool of a connected app. A look-up returns its result. A change, such as sending mail or "
                    "editing a file, does not happen now: the person gets a card with exactly these arguments and decides.",
     "inputSchema": {"type": "object", "required": ["tool", "arguments"], "properties": {
         "tool": {"type": "string", "description": "A tool name from find_app_tools"},
         "arguments": {"type": "object", "description": "The tool's arguments", "additionalProperties": True}}}},
]


def shorten(value: Any, limit: int = TEXT_CHARS) -> Any:
    """The same data with long texts cut, so one mail can't push out the rest."""
    if isinstance(value, str) and len(value) > limit:
        return f"{value[:limit]}… [{len(value) - limit} more characters]"
    if isinstance(value, dict):
        return {key: shorten(item, limit) for key, item in value.items()}
    if isinstance(value, list):
        return [shorten(item, limit) for item in value]
    return value


def render(value: Any) -> str:
    text = value if isinstance(value, str) else json.dumps(shorten(value), ensure_ascii=False)
    if len(text) <= ANSWER_CHARS:
        return text
    return f"{text[:ANSWER_CHARS]}\n[Cut off: {len(text) - ANSWER_CHARS} more characters. Ask for fewer or narrower results.]"


class AppTools:
    """One run's access. It remembers what the run looked at and which changes it wrote down."""

    def __init__(self, connections: Connections, looking: Callable[[str | None], None] = lambda _: None) -> None:
        self.connections = connections
        self.looking = looking
        self.looked: list[dict[str, Any]] = []
        self.changes: list[dict[str, Any]] = []

    async def answer(self, body: bytes) -> dict[str, Any] | None:
        """Answer one MCP message; None for one that needs no answer."""
        try:
            message = json.loads(body)
        except ValueError:
            return _error(None, -32700, "This isn't JSON.")
        if not isinstance(message, dict) or not isinstance(message.get("method"), str):
            # A client's own answer has no method. This server asks nothing, so there is nothing to match it to.
            return None if isinstance(message, dict) and "id" in message else _error(None, -32600, "Send one request at a time.")
        if "id" not in message:
            return None
        method, params = message["method"], message.get("params")
        params = params if isinstance(params, dict) else {}
        if method == "initialize":
            asked = params.get("protocolVersion")
            result: dict[str, Any] = {"protocolVersion": asked if asked in _PROTOCOLS else _PROTOCOLS[0],
                                      "capabilities": {"tools": {}}, "serverInfo": {"name": "lgt", "version": "1"}}
        elif method == "ping":
            result = {}
        elif method == "tools/list":
            result = {"tools": _TOOLS}
        elif method == "tools/call":
            arguments = params.get("arguments")
            result = await self._call(params.get("name"), arguments if isinstance(arguments, dict) else {})
        else:
            return _error(message["id"], -32601, "This server has no such method.")
        return {"jsonrpc": "2.0", "id": message["id"], "result": result}

    async def _call(self, name: Any, arguments: dict[str, Any]) -> dict[str, Any]:
        try:
            if name == FIND:
                text = await self._find(arguments.get("task"))
            elif name == USE:
                text = await self._use(arguments.get("tool"), arguments.get("arguments"))
            else:
                raise WorkspaceError(f"There is no tool {name!r}. Use {FIND} and {USE}.")
        except WorkspaceError as error:
            return {"content": [{"type": "text", "text": str(error)}], "isError": True}
        return {"content": [{"type": "text", "text": text}]}

    async def _find(self, task: Any) -> str:
        if not isinstance(task, str) or not task.strip():
            raise WorkspaceError("Say what you want to do in task.")
        self.looking(None)
        found = await self.connections.find_tools(task.strip()[:1000])
        return render(found) if found else "No connected app has a tool for that."

    async def _use(self, slug: Any, arguments: Any) -> str:
        if isinstance(arguments, str):
            # Some models write the object as text.
            try:
                arguments = json.loads(arguments)
            except ValueError:
                arguments = None
        if not isinstance(slug, str) or not slug.strip():
            raise WorkspaceError(f"Name a tool from {FIND}.")
        if not isinstance(arguments, dict):
            raise WorkspaceError("arguments must be an object.")
        if len(json.dumps(arguments)) > MAX_ARGUMENT_CHARS:
            raise WorkspaceError("These arguments are too long.")
        tool = await self.connections.tool(slug.strip())
        service, reads = tool["service"], tool["reads"]
        can_change = self.connections.can_change(service.id)
        if reads is False and not can_change:
            raise WorkspaceError(f"{service.name} is read only, so {tool['name']} isn't possible. The person can allow "
                                 "changes under Settings > Connected apps.")
        if reads is not False:
            self.looking(service.name)
            # Noted before the call: even a refusal can carry text that someone else wrote.
            self.looked.append({"app": service.id, "app_name": service.name, "action": tool["name"], "arguments": arguments})
            try:
                return render(await self.connections.look_up(tool["slug"], arguments))
            except WorkspaceError:
                # Composio didn't say what this tool does. It isn't one that only reads, so it needs the person's yes.
                if reads or not can_change:
                    raise
                self.looked.pop()
        change = {"app": service.id, "app_name": service.name, "tool": tool["slug"], "action": tool["name"],
                  "deletes": tool["deletes"], "arguments": arguments}
        if not any({**item, "request_id": None} == {**change, "request_id": None} for item in self.changes):
            if len(self.changes) >= MAX_CHANGES:
                raise WorkspaceError(f"At most {MAX_CHANGES} changes can wait under one message. Stop here and tell the person.")
            self.changes.append({"request_id": new_id(), **change})
        return ("Not done. This changes something, so the person gets a card under your message with exactly these "
                "arguments, and it happens only if they approve it there. Don't call this again. Tell them in a few "
                "words what is ready for them, and never that it was done.")


def _error(message_id: Any, code: int, text: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": message_id, "error": {"code": code, "message": text}}
