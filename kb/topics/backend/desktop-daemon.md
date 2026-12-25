---
id: 20261010-desktop-daemon
title: Desktop daemon lifecycle
tags: [backend, desktop, process, security, config]
created: 2026-10-10
updated: 2026-12-25
related: [20261008-runtime-and-config, 20261008-desktop-architecture, 20261008-gateway-http, 20261008-websocket-protocol, 20261008-running-locally, 20261012-device-pairing, 20261225-tray-and-notifications, 20261225-connections]
summary: How the desktop discovers, starts, authenticates to, and shuts down its persistent local backend.
---

# Desktop daemon lifecycle

The Tauri shell owns startup. The backend owns workspace state and publishes its connection details only when ready.

## Start and reconnect

`desktop/src-tauri/src/daemon.rs` implements the `ensure_backend` command registered in `lib.rs`. The desktop API client awaits it before loading workspace state. Concurrent startup calls share an attempt, and the Python `RuntimeLock` prevents duplicate writers across app processes.

The shell reads `data_dir/daemon.json` and verifies its token, PID, application identity, and API version through `/health`. It launches a backend if no live daemon is available. For a local-only listener, the backend command is:

```powershell
python -m lgt --config <absolute-config-path> --port 0 --daemon
```

The shell launches without a console and redirects standard streams to files. Closing the window leaves the daemon running, and Lgt in the [system tray](../desktop/tray-and-notifications.md). `--daemon` itself serves in the foreground, so another process manager can also host it.

Remote-enabled launch omits `--port 0` and uses the configured stable port. The same daemon serves local and paired remote clients. See [device pairing](device-pairing.md).

On Windows, `spawn_detached` requests a new process group, no console, and job breakaway. If a development host denies breakaway, launch falls back to a hidden process in the inherited job. That host can still terminate its descendants. The installed app launched normally is independent of a development host. See [Windows process creation flags](https://learn.microsoft.com/en-us/windows/win32/procthread/process-creation-flags).

## Discovery record (`lgt/daemon.py`)

`DaemonServer.startup` writes this record after ASGI startup and socket binding:

```json
{"pid":1234,"port":49152,"api_version":1,"token":"<per-launch-secret>","started_at":"2026-10-10T00:00:00+00:00"}
```

`DaemonState.publish` writes to an owner-private temporary file, flushes it, and atomically replaces `daemon.json`. POSIX uses mode `0600`. Windows uses a protected owner-and-SYSTEM DACL. The token is generated for each launch and never passed on the command line.

`DaemonState.remove` deletes only a descriptor whose PID and token match the current process. Normal shutdown removes discovery before releasing the workspace lock. A stale descriptor after a crash does not prove a process is alive. Never kill a PID solely because it appears in this file.

## Authentication and shutdown

- HTTP requests, including `/health`, require `Authorization: Bearer <token>` in daemon mode. Origin checks still apply. The launch token is accepted only over actual loopback; paired devices use persistent credentials when remote listening is enabled.
- The first WebSocket frame is `{"last_id":n,"token":"<token>"}`. Authentication must finish within five seconds, before replay or snapshots.
- `POST /shutdown` returns `{"status":"stopping"}` and requests graceful Uvicorn shutdown. Runtime cleanup stops runs and closes SQLite.
- Manual loopback startup without `--daemon` preserves the unauthenticated local development API. Non-loopback startup automatically enables daemon authentication. `/shutdown` is unavailable in that mode.

`desktop/src/api/client.ts` keeps the token in memory. Requests and media use `fetchBackendResource`; WebSocket startup uses `socketHandshake`. Credentials are never appended to URLs. Launch tokens stay in memory; paired-device credentials are stored in local storage as requested. Cross-origin resource requests and redirects are rejected.

**Quit Lgt**, in the sidebar and the tray menu, invokes `quit_workspace`. While agents have active runs on a local backend, it first asks through `QuitPrompt` whether to stop them or let them finish in the background. The window's close request (title-bar X, Alt+F4, taskbar) goes through `components/ClosePrompt.tsx`, which always prevents the native close and then either invokes `close_to_tray` (hide the window, keep everything running) or `quit_workspace` (stop it). A window whose workspace never opened invokes `quit_client` instead of hiding. The choice comes from the per-window `closeAction` in `store/ui.ts` (`ask` | `background` | `quit`, local storage `lgt.closeAction`, set in Settings → Window or by the prompt's "Remember my choice"); `ask` shows the prompt. A paired remote workspace never asks: closing hides the window in the tray, unless the choice is `quit`, which ends the client and leaves the workspace running. `core:window:allow-destroy` is granted because Tauri's `onCloseRequested` wrapper destroys the window when a handler doesn't prevent the close. An explicitly configured external or paired backend stays running when the desktop quits. A paired frontend invokes `quit_client`, even if an earlier local launch is still held in Rust state.

Shutdown distinguishes a refused connection from authentication, malformed-response, and timeout errors. An unverified shutdown keeps the window open with an error so the user can retry.

## Launch screen and diagnostics

`StartupOverlay` covers the workspace while discovery and the initial state load are pending. Its abstract background contains no workspace data. CSS frost, the Lgt mark and a thin progress bar accompany **Setting up your Lgt workspace**. Reduced-motion preferences stop the animation, and the title bar remains available.

Startup errors show a Retry action. Python daemon logs rotate at 5 MiB with three backups under `data_dir/logs/daemon.log`.

## Related

- [Runtime and configuration](runtime-and-config.md) — explicit settings and the single-writer lock.
- [Tray icon and notifications](../desktop/tray-and-notifications.md) — where the window goes when it closes.
- [Desktop architecture](../desktop/desktop-architecture.md) — boot sequence and UI ownership.
- [Gateway HTTP](gateway-http.md) — authentication, origins, and routes.
- [WebSocket protocol](websocket-protocol.md) — authenticated replay handshake.
- [Running locally](../operations/running-locally.md) — configuration overrides and packaging commands.

- [Device pairing and remote access](device-pairing.md) — persistent credentials and local device administration.
