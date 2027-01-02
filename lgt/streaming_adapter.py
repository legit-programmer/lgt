"""Bounded NDJSON subprocess runners for Claude, Gemini, and custom harnesses."""

from __future__ import annotations

import asyncio
import base64
import json
import os
import re
from pathlib import Path
from typing import Any, AsyncIterator

from . import tool_images
from .app_tools import TOOL_NAMES
from .models import Attachment, ConnectionAccess, NormalizedEvent, Turn
from .processes import OversizedLine, ProcessTree, read_lines, spawn_command


def capped_output(value: Any, cap: int) -> dict[str, Any]:
    raw = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, default=str)
    data = raw.encode("utf-8")
    return {"output": data[:cap].decode("utf-8", "ignore"), "bytes": len(data),
            "lines": len(raw.splitlines()), "truncated": len(data) > cap}


def tool_name(name: str) -> str:
    key = name.lower().replace("_", "")
    if "web" in key or "fetch" in key:
        return "web_fetch"
    if "shell" in key or "bash" in key or "command" in key or "exec" in key:
        return "bash"
    if "grep" in key or "search" in key or "glob" in key:
        return "grep"
    if "edit" in key or "write" in key or "patch" in key or "filechange" in key:
        return "edit"
    if "read" in key:
        return "read"
    return key


def tool_call(call_id: Any, name: str, arguments: Any) -> NormalizedEvent:
    inputs = arguments if isinstance(arguments, dict) else {"value": arguments}
    target = next((str(inputs[k]) for k in ("file_path", "path", "command", "pattern", "query", "url")
                   if k in inputs), "")
    if not target and tool_name(name) == "edit":
        changes = inputs.get("changes")
        if isinstance(changes, list) and changes:
            first = changes[0]
            if isinstance(first, dict):
                target = str(first.get("path") or first.get("file_path") or "")
    if tool_name(name) == "edit" and "old_string" in inputs and "new_string" in inputs:
        target = f"{target} {str(inputs['old_string'])[:60]} → {str(inputs['new_string'])[:60]}"
    normalized = tool_name(name)
    label = {"bash": "Bash", "read": "Read", "edit": "Edit", "grep": "Grep",
             "web_fetch": "Web Fetch"}.get(normalized, name)
    return NormalizedEvent("tool_call", {"tool_call_id": str(call_id), "tool": normalized,
                                         "name": name, "label": label,
                                         "summary": target[:240] or label, "input": inputs})


def tool_result(call_id: Any, value: Any, cap: int, *, is_error: bool = False,
                exit_code: int | None = None, duration_ms: int | None = None,
                image_dir: Path | None = None) -> NormalizedEvent:
    """A normalized tool result. Base64 images move to ``images`` as bytes.

    The output text keeps an ``[image: …]`` line in each image's place. The
    orchestrator stores the bytes as attachments (see ``tool_images``).
    ``image_dir`` resolves the ``lgt-spool:`` markers that ``sdk_host.py``
    leaves for images it lifted out of oversized lines.
    """
    images, value = take_images(value, image_dir)
    if isinstance(value, list) and all(isinstance(item, dict) for item in value):
        value = "\n".join(str(item.get("text", item)) for item in value)
    data = {"tool_call_id": str(call_id), "is_error": is_error,
            "exit_code": exit_code, "duration_ms": duration_ms, **capped_output(value, cap)}
    if images:
        data["images"] = images
    return NormalizedEvent("tool_result", data)


def take_images(value: Any, image_dir: Path | None) -> tuple[list[dict[str, Any]], Any]:
    """Lift images out of a tool result: ``[{media_type, data: bytes}]`` and the result without them."""
    images: list[dict[str, Any]] = []

    def take(encoded: str) -> dict[str, str]:
        if encoded.startswith(tool_images.SPOOL_PREFIX):
            name = encoded[len(tool_images.SPOOL_PREFIX):]
            if image_dir is None or not tool_images.SPOOL_NAME.fullmatch(name):
                return tool_images.placeholder(None, None)
            path = image_dir / name
            try:
                data: bytes | None = path.read_bytes()
                path.unlink()
            except OSError:
                return tool_images.placeholder(None, None)
        else:
            data = tool_images.decode(encoded, len(encoded))
        media_type = tool_images.sniff(data) if data else None
        if media_type is None or data is None:
            return tool_images.placeholder(None, None)
        images.append({"media_type": media_type, "data": data})
        return tool_images.placeholder(media_type, len(data))

    value, _ = tool_images.replace_images(value, take)
    return images, value


def usage(data: dict[str, Any], *, claude: bool = False, gemini: bool = False) -> NormalizedEvent:
    def number(*keys: str) -> int:
        for key in keys:
            value = data.get(key)
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                return int(value)
        return 0
    token_in = number("tokens_in", "input_tokens", "inputTokens", "promptTokens")
    token_out = number("tokens_out", "output_tokens", "outputTokens", "candidatesTokens")
    cached = number("tokens_cached_in", "cache_read_input_tokens", "cached_input_tokens", "cachedInputTokens", "cachedContentTokenCount", "cached")
    creation = number("tokens_cache_creation", "cache_creation_input_tokens", "cache_creation_tokens", "cache_write_input_tokens")
    reasoning = number("tokens_reasoning", "reasoning_output_tokens", "thoughtsTokenCount", "reasoningTokens", "thoughts")
    reported_total = number("tokens_total", "total_tokens", "totalTokens", "totalTokenCount")
    total = reported_total or token_in + token_out + (cached + creation if claude else reasoning if gemini else 0)
    return NormalizedEvent("usage", {"tokens_in": token_in, "tokens_out": token_out,
                                      "tokens_cached_in": cached, "tokens_cache_creation": creation,
                                      "tokens_reasoning": reasoning, "tokens_total": total,
                                      "context_tokens": data.get("context_tokens"),
                                      "model_context_window": data.get("model_context_window") or data.get("modelContextWindow")})


def structured_error(message: str, *, exit_code: int | None = None, cancelled: bool = False) -> dict[str, Any]:
    lower = message.lower()
    code = ("cancelled" if cancelled else "auth" if any(x in lower for x in ("auth", "login", "unauthorized"))
            else "oom" if "out of memory" in lower or "oom" in lower
            else "timeout" if "timed out" in lower else "signal" if exit_code is not None and exit_code < 0
            else "harness")
    return {"code": code, "message": message, "exit_code": exit_code,
            "signal": -exit_code if exit_code is not None and exit_code < 0 else None}


#: The MCP server name agents see, and the variable that holds a run's token.
CONNECTIONS_SERVER = "connections"
CONNECTIONS_TOKEN = "LGT_CONNECTIONS_TOKEN"


def connection_env(access: ConnectionAccess) -> dict[str, str]:
    """The run's environment: its token, and no web proxy between the CLI and this computer."""
    env = {**os.environ, CONNECTIONS_TOKEN: access.token}
    for name in ("NO_PROXY", "no_proxy"):
        env[name] = ",".join(filter(None, (os.environ.get(name) or os.environ.get("NO_PROXY"), "127.0.0.1")))
    return env


class StreamingRunner:
    """One subprocess per turn; subclasses translate their native stream."""

    terminal_is_last = False
    #: Keep stdin open until the first terminal event so the run can take
    #: steering input. Input written before then is always processed: within
    #: the turn, or as a follow-up turn of the same process.
    keeps_stdin_open = False
    #: This run's MCP settings, while the person's connected services are open to it.
    _connections_file: Path | None = None

    def __init__(self, command: tuple[str, ...], *, tool_output_cap: int, line_limit: int,
                 cancel_grace_seconds: float, log_dir: str | Path) -> None:
        self.command = command
        self.tool_output_cap = tool_output_cap
        self.line_limit = line_limit
        self.cancel_grace_seconds = cancel_grace_seconds
        self.log_dir = Path(log_dir)
        self._tree: ProcessTree | None = None
        self._cancelled = False
        self._stdin_open = False
        self._steered = False
        self._finished = asyncio.Event()

    def argv(self, turn: Turn) -> tuple[str, ...]:
        raise NotImplementedError

    def stdin(self, turn: Turn) -> bytes | None:
        return None

    def connection_settings(self, url: str) -> dict[str, Any] | None:
        """The CLI's own settings for an MCP server at ``url``; None when it can't take one.

        They go into a file for this run and name the token's variable, never the token.
        """
        return None

    def env(self, turn: Turn) -> dict[str, str] | None:
        return connection_env(turn.connections) if self._connections_file is not None else None

    def _write_connections(self, turn: Turn) -> None:
        self._connections_file = None
        settings = self.connection_settings(turn.connections.url) if turn.connections is not None else None
        if settings is not None:
            path = (self.log_dir / f"{turn.run.run_id}.mcp.json").resolve()
            path.write_text(json.dumps(settings), encoding="utf-8")
            self._connections_file = path

    def translate(self, event: dict[str, Any]) -> list[NormalizedEvent]:
        raise NotImplementedError

    def oversized(self, line: OversizedLine) -> list[NormalizedEvent]:
        """Handle a stdout line over ``line_limit``; failing the run is the default."""
        raise ValueError(f"NDJSON line exceeds {self.line_limit} bytes")

    def _close_stdin(self) -> None:
        self._stdin_open = False
        tree = self._tree
        if tree is not None and tree.process.stdin is not None:
            tree.process.stdin.close()

    async def cancel(self, reason: str) -> None:
        self._cancelled = True
        tree = self._tree
        if tree is None or tree.process.returncode is not None:
            return
        await tree.terminate(self.cancel_grace_seconds)

    async def start(self, turn: Turn) -> AsyncIterator[NormalizedEvent]:
        self._finished.clear()
        self._cancelled = False
        self._steered = False
        self.log_dir.mkdir(parents=True, exist_ok=True)
        terminal_seen = False
        terminal: dict[str, Any] = {"ok": False, "error": None, "exit_code": None, "cancelled": False}
        proc: asyncio.subprocess.Process | None = None
        argv: tuple[str, ...] = ()
        log_task: asyncio.Task[None] | None = None
        try:
            input_bytes = await asyncio.to_thread(self.stdin, turn)
            self._write_connections(turn)
            argv = self.argv(turn)
            self._tree = await spawn_command(list(argv), turn.channel.cwd, self.env(turn),
                                             line_limit=self.line_limit)
            proc = self._tree.process
            yield NormalizedEvent("process_started", {"pgid": proc.pid})
            async def stderr_log() -> None:
                with (self.log_dir / f"{turn.run.run_id}.stderr.log").open("wb") as log:
                    while chunk := await proc.stderr.read(65536):
                        log.write(chunk)
            log_task = asyncio.create_task(stderr_log())
            if input_bytes is not None:
                proc.stdin.write(input_bytes)
                await proc.stdin.drain()
            if proc.stdin:
                self._stdin_open = self.keeps_stdin_open
                if not self._stdin_open:
                    proc.stdin.close()
            # Output after a terminal event belongs to a follow-up turn that
            # handles steering input written before stdin closed.
            turn_ended = False
            async for line in read_lines(proc.stdout, self.line_limit, keep_oversized=True):
                if terminal_seen and self.terminal_is_last:
                    raise ValueError("custom harness emitted data after its terminal event")
                if isinstance(line, OversizedLine):
                    items = self.oversized(line)
                else:
                    try:
                        decoded = json.loads(line)
                    except (UnicodeError, json.JSONDecodeError) as exc:
                        raise ValueError("invalid harness NDJSON") from exc
                    if not isinstance(decoded, dict):
                        raise ValueError("harness NDJSON event must be an object")
                    items = self.translate(decoded)
                for item in items:
                    if item.kind == "run_finished":
                        if terminal_seen:
                            # A follow-up turn cannot hide an earlier failure.
                            item = NormalizedEvent("run_finished", {
                                **item.data, "ok": terminal["ok"] and item.data.get("ok", False),
                                "error": terminal["error"] or item.data.get("error")})
                        terminal_seen = turn_ended = True
                        terminal.update(item.data)
                        if self._stdin_open:
                            self._close_stdin()
                        continue
                    if turn_ended and self._steered and item.kind in _TURN_OUTPUT:
                        turn_ended = False
                        yield NormalizedEvent("turn_completed",
                                              {"final_message": terminal.get("final_message")})
                    yield item
            await proc.wait()
            await log_task
            terminal["exit_code"] = proc.returncode
            if proc.returncode:
                terminal["ok"] = False
                terminal["error"] = terminal["error"] or structured_error(
                    f"{argv[0]} exited {proc.returncode}", exit_code=proc.returncode)
            elif not terminal_seen:
                terminal["error"] = structured_error("harness ended without a terminal event")
        except Exception as exc:
            terminal["ok"] = False
            terminal["exit_code"] = proc.returncode if proc else None
            terminal["error"] = structured_error(str(exc), exit_code=terminal["exit_code"])
            if self._tree:
                await self._tree.terminate(0)
                terminal["exit_code"] = self._tree.process.returncode
                if isinstance(terminal["error"], dict):
                    terminal["error"]["exit_code"] = terminal["exit_code"]
        finally:
            self._stdin_open = False
            if self._tree is not None:
                await self._tree.close()
            if log_task is not None:
                await log_task
            if self._connections_file is not None:
                self._connections_file.unlink(missing_ok=True)
            self._tree = None
            self._finished.set()
        terminal["cancelled"] = self._cancelled or terminal["cancelled"]
        if terminal["cancelled"]:
            terminal["ok"] = False
            terminal["error"] = structured_error("run cancelled", cancelled=True)
        yield NormalizedEvent("run_finished", terminal)


_TURN_OUTPUT = frozenset({"text_delta", "message", "tool_call", "tool_result"})
_TOOL_USE_ID = re.compile(rb'"tool_use_id"\s*:\s*"([^"\\]+)"')


_CLAUDE_LIMIT_WINDOWS = (("primary", "five_hour", 5 * 60), ("secondary", "seven_day", 7 * 24 * 60))


def claude_limits(info: Any) -> dict[str, Any]:
    """Map Claude's ``rate_limit_info`` to the snapshot shape Codex limits use.

    The CLI reports each subscription window's ``utilization`` as a 0-1 fraction
    and ``resetsAt`` in epoch seconds; the snapshot carries ``used_percent``.
    """
    windows = info.get("unifiedWindows") if isinstance(info, dict) else None
    if not isinstance(windows, dict):
        return {}
    snapshot: dict[str, Any] = {}
    for slot, key, minutes in _CLAUDE_LIMIT_WINDOWS:
        window = windows.get(key)
        utilization = window.get("utilization") if isinstance(window, dict) else None
        if isinstance(utilization, bool) or not isinstance(utilization, (int, float)):
            continue
        resets = window.get("resetsAt")
        snapshot[slot] = {"used_percent": round(min(max(utilization, 0), 1) * 100),
                          "window_duration_mins": minutes,
                          "resets_at": resets if isinstance(resets, (int, float)) and not isinstance(resets, bool) else None}
    return snapshot


class ClaudeRunner(StreamingRunner):
    def argv(self, turn: Turn) -> tuple[str, ...]:
        args = (*self.command, "-p", "--output-format", "stream-json", "--verbose",
                "--include-partial-messages", "--input-format", "stream-json",
                "--model", turn.agent.model,
                "--append-system-prompt", turn.agent.system_prompt)
        if turn.agent.reasoning_effort is not None:
            args += ("--effort", turn.agent.reasoning_effort)
        if turn.chat_only and turn.connections is not None:
            # No built-in tools, and of all MCP servers only Lgt's own.
            args += ("--tools", "", "--strict-mcp-config", "--mcp-config", str(self._connections_file),
                     "--allowedTools", f"mcp__{CONNECTIONS_SERVER}", "--permission-mode", "dontAsk")
        elif turn.chat_only:
            args += ("--tools", "", "--disallowedTools", "mcp__*", "--permission-mode", "dontAsk")
        elif turn.agent.allowed_tools:
            args += ("--tools", ",".join(turn.agent.allowed_tools),
                     "--disallowedTools", "mcp__*",
                     "--allowedTools", *turn.agent.allowed_tools, "--permission-mode", "dontAsk")
        else:
            args += ("--permission-mode", "bypassPermissions")
            if self._connections_file is not None:
                args += ("--mcp-config", str(self._connections_file))
        if turn.run.session_mode == "resume" and turn.session and turn.session.harness_session_id:
            args += ("--resume", turn.session.harness_session_id)
        return (*args, *getattr(turn.agent, "extra_args", []))

    keeps_stdin_open = True

    def connection_settings(self, url: str) -> dict[str, Any]:
        return {"mcpServers": {CONNECTIONS_SERVER: {
            "type": "http", "url": url, "headers": {"Authorization": f"Bearer ${{{CONNECTIONS_TOKEN}}}"}}}}

    def stdin(self, turn: Turn) -> bytes:
        return self._user_line(turn.prompt, turn.attachments)

    async def steer(self, prompt: str, attachments: tuple[Attachment, ...] = ()) -> bool:
        """Write another user message to the running CLI's stream-json input.

        The CLI adds it to the turn at the next tool boundary, or runs it as a
        follow-up turn when the current one is already answering.
        """
        if not self._stdin_open or self._cancelled:
            return False
        line = await asyncio.to_thread(self._user_line, prompt, attachments)
        tree = self._tree
        if not self._stdin_open or self._cancelled or tree is None or tree.process.stdin is None:
            return False
        try:
            tree.process.stdin.write(line)
        except (ConnectionError, OSError):
            return False
        self._steered = True
        try:
            await tree.process.stdin.drain()
        except (ConnectionError, OSError):
            pass  # The process is gone; its run fails on its own.
        return True

    def _user_line(self, prompt: str, attachments: tuple[Attachment, ...]) -> bytes:
        blocks: list[dict[str, Any]] = [{"type": "text", "text": prompt}]
        for attachment in attachments:
            if attachment.media_type not in {"image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf"}:
                continue
            blocks.append({"type": "document" if attachment.media_type == "application/pdf" else "image",
                           "source": {"type": "base64", "media_type": attachment.media_type,
                                      "data": base64.b64encode(Path(attachment.path).read_bytes()).decode("ascii")}})
        payload = {"type": "user", "message": {"role": "user", "content": blocks},
                   "parent_tool_use_id": None}
        return (json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8")

    def translate(self, event: dict[str, Any]) -> list[NormalizedEvent]:
        kind = event.get("type")
        if kind == "system" and event.get("session_id"):
            return [NormalizedEvent("run_started", {"harness_session_id": event["session_id"]})]
        if kind == "stream_event":
            inner = event.get("event") or {}
            delta = inner.get("delta") or {}
            if inner.get("type") == "content_block_delta" and delta.get("type") == "text_delta":
                return [NormalizedEvent("text_delta", {"text": delta.get("text", "")})]
        if kind == "assistant":
            results = []
            for block in (event.get("message") or {}).get("content", []):
                if block.get("type") == "tool_use":
                    results.append(tool_call(block.get("id"), block.get("name", "tool"), block.get("input", {})))
                elif block.get("type") == "text":
                    results.append(NormalizedEvent("message", {"text": block.get("text", "")}))
            return results
        if kind == "user":
            return [tool_result(block.get("tool_use_id"), block.get("content", ""), self.tool_output_cap,
                                is_error=bool(block.get("is_error")))
                    for block in (event.get("message") or {}).get("content", [])
                    if block.get("type") == "tool_result"]
        if kind == "rate_limit_event":
            snapshot = claude_limits(event.get("rate_limit_info"))
            return [NormalizedEvent("limits", {"snapshot": snapshot})] if snapshot else []
        if kind == "result":
            items = [usage(event.get("usage") or {}, claude=True)] if event.get("usage") else []
            denials = event.get("permission_denials") or []
            denied_tools = sorted({str(denial.get("tool_name", "tool")) for denial in denials})
            error = ({"code": "permission", "message": "Agent permissions blocked tools: " + ", ".join(denied_tools)}
                     if denials else structured_error(str(event.get("result") or event.get("subtype"))) if event.get("is_error") else None)
            terminal = {"ok": not event.get("is_error", False) and not denials,
                        "error": error, "cancelled": False}
            if isinstance(event.get("result"), str):
                terminal["final_message"] = {"text": event["result"]}
            items.append(NormalizedEvent("run_finished", terminal))
            return items
        return []

    def oversized(self, line: OversizedLine) -> list[NormalizedEvent]:
        """Replace an over-limit tool result, such as a screenshot read, with a note.

        Claude prints each tool result as one ``user`` line, with images inline as
        base64, so a large image can pass ``line_limit`` in an otherwise healthy run.
        Any other oversized line still fails the run.
        """
        call_ids = list(dict.fromkeys(match.decode("utf-8", "replace")
                                      for match in _TOOL_USE_ID.findall(line.head)))
        if not call_ids or b'"type":"user"' not in line.head.replace(b" ", b""):
            return super().oversized(line)
        note = (f"[Output omitted: this tool result was {line.size} bytes, over the "
                f"{self.line_limit}-byte ndjson_line_limit.]")
        results = [tool_result(call_id, note, self.tool_output_cap) for call_id in call_ids]
        for result in results:
            result.data.update(bytes=line.size, truncated=True)
        return results


class GeminiRunner(StreamingRunner):
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._text = ""
        self._has_message = False
        self._final_text = ""

    def argv(self, turn: Turn) -> tuple[str, ...]:
        args = (*self.command, "--output-format", "stream-json", "--model", turn.agent.model,
                "--approval-mode", "default" if turn.chat_only else "yolo")
        if turn.run.session_mode == "resume" and turn.session and turn.session.harness_session_id:
            args += ("--resume", turn.session.harness_session_id)
        return (*args, *getattr(turn.agent, "extra_args", []))

    def stdin(self, turn: Turn) -> bytes:
        """The whole prompt. An argument has a length limit, 32,767 characters on Windows, that history soon passes."""
        return f"{turn.agent.system_prompt}\n\n{turn.prompt}".encode("utf-8")

    def env(self, turn: Turn) -> dict[str, str] | None:
        if not turn.chat_only:
            return None
        # Gemini reads a folder's settings only when it trusts the folder. This one is Everything's own.
        env = connection_env(turn.connections) if turn.connections is not None else dict(os.environ)
        return {**env, "GEMINI_CLI_TRUST_WORKSPACE": "true"}

    def _write_connections(self, turn: Turn) -> None:
        """Take away Gemini's own tools in Everything's folder. No flag does that; ``tools.core`` is the list it keeps."""
        if not turn.chat_only:
            return
        settings: dict[str, Any] = {"tools": {"core": []}, "mcp": {"allowed": [CONNECTIONS_SERVER]}}
        if turn.connections is not None:
            settings["tools"]["core"] = [f"mcp_{CONNECTIONS_SERVER}_{name}" for name in TOOL_NAMES]
            settings["mcpServers"] = {CONNECTIONS_SERVER: {
                "httpUrl": turn.connections.url, "headers": {"Authorization": f"Bearer ${CONNECTIONS_TOKEN}"}, "trust": True}}
        path = Path(turn.channel.cwd) / ".gemini" / "settings.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(settings), encoding="utf-8")

    def translate(self, event: dict[str, Any]) -> list[NormalizedEvent]:
        kind = event.get("type")
        if kind == "init":
            return [NormalizedEvent("run_started", {"harness_session_id": event.get("session_id")})]
        if kind == "message" and event.get("role") == "assistant":
            text = event.get("content", "")
            if event.get("delta"):
                self._text += text
                self._final_text += text
                return [NormalizedEvent("text_delta", {"text": text})]
            self._has_message = True
            self._final_text = text
            return [NormalizedEvent("message", {"text": text})]
        if kind == "tool_use":
            self._final_text = ""
            return [tool_call(event.get("tool_id"), event.get("tool_name", "tool"), event.get("parameters", {}))]
        if kind == "tool_result":
            self._final_text = ""
            return [tool_result(event.get("tool_id"), event.get("output", ""), self.tool_output_cap,
                                is_error=not event.get("status", "success") == "success")]
        if kind == "result":
            stats = event.get("stats") or {}
            totals = stats.get("model_usage") or stats.get("models") or {}
            if isinstance(totals, dict) and totals and "input_tokens" not in stats:
                tokens = [v.get("tokens") or v for v in totals.values() if isinstance(v, dict)]
                summed = {key: sum(int(t.get(key, 0) or 0) for t in tokens if isinstance(t, dict))
                          for key in ("input", "output", "cached", "thoughts", "total")}
                stats = {**stats, "input_tokens": summed["input"], "output_tokens": summed["output"],
                         "cached_input_tokens": summed["cached"], "reasoningTokens": summed["thoughts"],
                         "total_tokens": summed["total"]}
            items = [usage(stats, gemini=True)]
            if self._text and not self._has_message:
                items.append(NormalizedEvent("message", {"text": self._text}))
            items.append(NormalizedEvent("run_finished", {"ok": event.get("status") == "success",
                "error": structured_error(str(event.get("error", "Gemini run failed"))) if event.get("status") != "success" else None,
                "cancelled": False, "final_message": {"text": self._final_text}}))
            return items
        if kind == "error":
            return []
        return []


class CustomRunner(StreamingRunner):
    """Version 1 contract: one request line on stdin; normalized events on stdout."""

    terminal_is_last = True

    def argv(self, turn: Turn) -> tuple[str, ...]:
        return (*turn.agent.command, *getattr(turn.agent, "extra_args", []))

    def stdin(self, turn: Turn) -> bytes:
        payload = {"type": "turn", "version": 1, "run_id": turn.run.run_id,
                   "prompt": turn.prompt, "model": turn.agent.model,
                   "reasoning_effort": turn.agent.reasoning_effort,
                   "system_prompt": turn.agent.system_prompt,
                   "session_mode": turn.run.session_mode,
                   "session_id": turn.session.harness_session_id if turn.session else None,
                   "allowed_tools": turn.agent.allowed_tools,
                   "attachments": [a.summary() | {"path": a.path} for a in turn.attachments]}
        return (json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8")

    def translate(self, event: dict[str, Any]) -> list[NormalizedEvent]:
        kind = event.get("type")
        if kind == "run_started":
            return [NormalizedEvent("run_started", {"harness_session_id": event.get("session_id")})]
        if kind in ("text_delta", "message"):
            data = {"text": str(event.get("text", ""))}
            if kind == "message" and "phase" in event:
                if event["phase"] not in {"commentary", "final_answer"}:
                    raise ValueError("message phase must be commentary or final_answer")
                data["phase"] = event["phase"]
            if kind == "message" and "transfer" in event:
                data["transfer"] = event["transfer"]
            return [NormalizedEvent(kind, data)]
        if kind == "tool_call":
            call = tool_call(event.get("tool_call_id"), event.get("tool", "tool"), event.get("input", {}))
            if isinstance(event.get("label"), str):
                call.data["label"] = event["label"]
            if isinstance(event.get("summary"), str):
                call.data["summary"] = event["summary"]
            return [call]
        if kind == "tool_result":
            return [tool_result(event.get("tool_call_id"), event.get("output", ""), self.tool_output_cap,
                                is_error=bool(event.get("is_error")), exit_code=event.get("exit_code"),
                                duration_ms=event.get("duration_ms"))]
        if kind == "usage":
            return [usage(event)]
        if kind == "limits":
            return [NormalizedEvent("limits", {"snapshot": event.get("snapshot", {})})]
        if kind == "run_finished":
            error = event.get("error")
            if error is not None and not isinstance(error, dict):
                error = structured_error(str(error), exit_code=event.get("exit_code"))
            return [NormalizedEvent("run_finished", {"ok": event.get("ok") is True,
                "error": error or (structured_error("custom harness failed") if not event.get("ok") else None),
                "exit_code": event.get("exit_code"),
                "cancelled": bool(event.get("cancelled"))})]
        raise ValueError(f"unsupported custom event type: {kind}")
