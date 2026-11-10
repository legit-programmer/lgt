"""Byte-level stdio host for the official Codex SDK's app-server process.

This module forwards JSON-RPC unchanged. It bounds each stdout line before
the SDK's unbounded readline sees it, records stderr, and owns the process
tree. It deliberately does not implement the app-server protocol.

The one exception is a line over the limit. Tool results such as MCP
screenshots carry base64 images that can exceed it. Such a line is spooled
to disk (up to ``--spool-limit``), its images are written to ``--spool-dir``
and replaced by ``lgt-spool:<file>`` markers, and the shrunken line is
forwarded. The Codex adapter turns the markers back into images. Without
``--spool-dir`` every line over the limit is refused, as before.
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import subprocess
import sys
import tempfile
import threading
import uuid
from pathlib import Path

try:
    from . import processes, tool_images
except ImportError:  # Executed as an absolute script by the SDK.
    import processes
    import tool_images


def _write_all(fd: int, data: bytes) -> None:
    view = memoryview(data)
    while view:
        written = os.write(fd, view)
        if written <= 0:
            raise BrokenPipeError("stdio pipe closed")
        view = view[written:]


def _stdin_pump(destination, stop) -> None:
    try:
        while data := os.read(sys.stdin.fileno(), 65536):
            destination.write(data)
    except (BrokenPipeError, OSError):
        pass
    finally:
        # The SDK/backend owns this pipe. EOF means it can no longer receive
        # notifications, so no harness descendant may keep running.
        stop()
        try:
            destination.close()
        except OSError:
            pass


def _stderr_pump(source, path: Path) -> None:
    with path.open("ab", buffering=0) as log:
        while data := os.read(source.fileno(), 65536):
            log.write(data)


def _shrink(spool, line_limit: int, spool_dir: Path) -> bytes:
    """Write an oversized line's images to files and return the line without them."""
    spool.seek(0)
    raw = spool.read()
    try:
        message = json.loads(raw)
    except ValueError:
        raise ValueError(f"app-server output line exceeds {line_limit} bytes") from None

    def spool_image(encoded: str):
        data = tool_images.decode(encoded, len(encoded))
        if data is None:
            return tool_images.placeholder(None, None)
        media_type = tool_images.sniff(data)
        name = f"{uuid.uuid4().hex}.{tool_images.EXTENSIONS[media_type]}"
        (spool_dir / name).write_bytes(data)
        return {"type": "image", "mimeType": media_type, "data": tool_images.SPOOL_PREFIX + name}

    message, changed = tool_images.replace_images(message, spool_image)
    line = json.dumps(message, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if not changed or len(line) > line_limit:
        raise ValueError(f"app-server output line exceeds {line_limit} bytes"
                         + (" after its images were removed" if changed else ""))
    return line + b"\n"


def _stdout_pump(source, line_limit: int, spool_limit: int, spool_dir: Path | None) -> None:
    """Forward stdout by line. A line over ``line_limit`` must fit once its images are removed."""
    line = bytearray()
    spool = None
    spooled = 0
    try:
        while data := os.read(source.fileno(), 65536):
            out = bytearray()
            start = 0
            while start < len(data):
                newline = data.find(b"\n", start)
                end = len(data) if newline < 0 else newline + 1
                piece = data[start:end]
                start = end
                body = len(piece) - (1 if newline >= 0 else 0)
                if spool is None and len(line) + body <= line_limit:
                    line += piece
                else:
                    if spool is None:
                        if spool_dir is None:
                            raise ValueError(f"app-server output line exceeds {line_limit} bytes")
                        spool_dir.mkdir(parents=True, exist_ok=True)
                        spool = tempfile.TemporaryFile(dir=spool_dir)
                        spool.write(line)
                        spooled = len(line)
                        line.clear()
                    spool.write(piece)
                    spooled += len(piece)
                    if spooled > spool_limit:
                        raise ValueError(f"app-server output line exceeds {spool_limit} bytes")
                if newline >= 0:
                    if spool is None:
                        out += line
                        line.clear()
                    else:
                        out += _shrink(spool, line_limit, spool_dir)
                        spool.close()
                        spool = None
            if out:
                _write_all(sys.stdout.fileno(), bytes(out))
        if line:
            # A last line without a newline is still forwarded, as before.
            _write_all(sys.stdout.fileno(), bytes(line))
    finally:
        if spool is not None:
            spool.close()


def _main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--log", required=True)
    parser.add_argument("--line-limit", required=True, type=int)
    parser.add_argument("--spool-limit", type=int)
    parser.add_argument("--spool-dir")
    parser.add_argument("command", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    spool_limit = args.line_limit if args.spool_limit is None else args.spool_limit
    if args.line_limit <= 0 or spool_limit < args.line_limit or not command:
        parser.error("positive line limit, a spool limit at least as large, and command required")
    log_path = Path(args.log)
    log_path.parent.mkdir(parents=True, exist_ok=True)

    job = None
    if os.name != "nt":
        # Make the host PID the persistent process-group ID recorded on runs.
        # The app-server inherits this group, so restart recovery can killpg
        # the stored host PID even after the app-server leader has exited.
        os.setsid()
    if os.name == "nt":
        proc = subprocess.Popen(
            [sys.executable, processes.__file__, "--lgt-launcher"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            bufsize=0, creationflags=subprocess.CREATE_NEW_PROCESS_GROUP,
        )
        try:
            job = processes._create_job()
            processes._assign_job(job, proc.pid)
            payload = json.dumps(command, ensure_ascii=False).encode("utf-8")
            proc.stdin.write(len(payload).to_bytes(4, "big") + payload)
        except BaseException:
            if job is not None:
                processes._kernel32.CloseHandle(job)
            proc.kill()
            proc.wait()
            raise
    else:
        proc = subprocess.Popen(
            command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, bufsize=0,
        )

    stopping = False
    kill_timer = None

    def force_kill():
        try:
            os.killpg(os.getpgrp(), signal.SIGKILL)
        except ProcessLookupError:
            pass

    def stop(_signum=None, _frame=None):
        nonlocal job, stopping, kill_timer
        if stopping:
            return
        stopping = True
        if job is not None:
            processes._kernel32.CloseHandle(job)
            job = None
        elif os.name != "nt":
            try:
                os.killpg(os.getpgrp(), signal.SIGTERM)
            except ProcessLookupError:
                pass
            kill_timer = threading.Timer(1.0, force_kill)
            kill_timer.daemon = True
            kill_timer.start()

    signal.signal(signal.SIGTERM, stop)
    if os.name != "nt":
        signal.signal(signal.SIGINT, stop)
    stdin_thread = threading.Thread(target=_stdin_pump, args=(proc.stdin, stop), daemon=True)
    stderr_thread = threading.Thread(target=_stderr_pump, args=(proc.stderr, log_path), daemon=True)
    stdin_thread.start()
    stderr_thread.start()
    failed = False
    try:
        _stdout_pump(proc.stdout, args.line_limit, spool_limit,
                     Path(args.spool_dir) if args.spool_dir else None)
    except (ValueError, BrokenPipeError) as error:
        failed = True
        with log_path.open("ab") as log:
            log.write(f"\nSDK host: {error}\n".encode())
        print(f"SDK host: {error}", file=sys.stderr, flush=True)
        stop()
    finally:
        if proc.poll() is None:
            stop()
        code = proc.wait()
        stderr_thread.join(timeout=2)
        if kill_timer is not None:
            kill_timer.cancel()
        if job is not None:
            processes._kernel32.CloseHandle(job)
    return 2 if failed else code


if __name__ == "__main__":
    try:
        sys.exit(_main())
    except Exception as error:
        print(f"SDK host failed: {error}", file=sys.stderr)
        sys.exit(2)
