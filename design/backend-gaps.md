# Backend gaps for the Lgt screens

## Focus mode (implemented 2026-10-25)

Channels and DMs persist `focus_mode`, default off. The backend keeps quiet activity out of live frames and the log, retains final replies and tool summaries, and rebuilds quiet context without native CLI session history. Both headers expose an authoritative toggle that applies to the next turn. Switching on cannot restore discarded activity. See [Focus mode](../kb/topics/backend/focus-mode.md) and the [channel patch contract](../docs/backend-reference.md#channel-changes).

The contracts in the sections after "Open" are implemented. The original gap descriptions are retained as the acceptance checklist. See the [backend reference](../docs/backend-reference.md) and [custom harness protocol](../docs/custom-harness.md) for the current API.

Message replies are implemented through optional `reply_to_seq`/`reply_selection` fields and `POST /channels/{id}/reply-preview`. The backend owns quote snapshots, truncation and automatic author targeting; the desktop supplies the user's selection and displays the returned quote. See [Message replies](../kb/topics/backend/message-replies.md).

Skill discovery and invocation are implemented for Codex and Claude through `GET /channels/{id}/skills` and `POST …/skills/invoke`. The server owns source identity, eligible executors, primary defaults, declared tool checks and queued revalidation. The desktop offers explicit backend/agent choices and permission-failure recovery. Gemini/custom skill discovery remains an adapter extension. See [Skill discovery and invocation](../kb/topics/backend/skill-invocation.md).

When a DM skill gets a separate turn, later queued requests stay outside that turn's prompt and history cursor. Desktop and mobile continue to show those requests as queued, with Cancel and eligible Steer actions until delivery. See [Dispatch and queue](../kb/topics/backend/dispatch-and-queue.md).

Finished work is implemented as a separate opt-in workspace inbox. The backend owns eligible terminal runs, reply/failure anchors, the preference and durable review records, and broadcasts authoritative snapshots. The per-channel Runs panel is unchanged. See [Finished work inbox](../docs/backend-reference.md#finished-work-inbox).

Saved messages are implemented with durable owner-scoped references and a server-resolved, authorized `saved_messages` snapshot. The desktop uses message actions and a Saved list with exact channel/thread anchors; no conversation event is appended. See [Saved messages](../docs/backend-reference.md#saved-messages).

## Open: found while building the desktop app

Inline agent transfers are implemented through `<@agent_id:handoff>` and `<@agent_id:delegation>` in completed agent messages. The backend owns dispatch and ownership; the desktop renders known targets as `@handle`. See [agent transfers](../docs/backend-reference.md#channel-changes).

These gaps came up while wiring the Tauri app in [`desktop/`](../desktop/) to a live backend. D1 and D2 are implemented. D3 through D6 remain open, and the app omits unsupported controls.

### D1. Daemon handshake (implemented)

The Tauri shell discovers an existing daemon through `data_dir/daemon.json`, verifies its identity and API version with an authenticated health request, or starts a detached backend on an available loopback port. The file is published atomically only after startup and binding, with owner-private access.

HTTP uses a per-launch Bearer token. WebSocket clients send the token in their first frame. `POST /shutdown` stops the runtime cleanly. Closing the window keeps the daemon running and Lgt in the system tray; **Quit Lgt** stops the managed daemon. Logs rotate in `data_dir/logs/daemon.log`.

The launch overlay shows **Setting up your Lgt workspace** until discovery and the initial state load finish. It uses CSS frost, an animated Lgt mark, and reduced-motion support. Failed startup offers Retry.

The desktop release build bundles a real Python runtime and dependencies. See the [desktop README](../desktop/README.md) and [daemon lifecycle](../kb/topics/backend/desktop-daemon.md).

The tray icon and "needs you" notifications are built on it. Start at login and automatic restart of an incompatible daemon after updates remain separate follow-up work. An incompatible live daemon is reported rather than terminated by PID.

Device pairing now reuses the gateway with named persistent credentials, local-only administration, and immediate socket revocation. The host desktop displays QR codes in Settings → Devices. A native mobile scanner remains client work; see [the pairing contract](../docs/backend-reference.md#device-pairing-and-remote-access).

### D2. WebSocket head cursor — implemented

Fresh connections send `{"last_id": null}`. The backend subscribes and acknowledges the current head with a `cursor` frame without historical replay. The desktop refreshes already loaded timelines after acknowledgment to close the startup race, and retains the cursor for missed-event replay on reconnect. Channel history loads in pages of 100, with earlier pages requested on scroll. Replay overflow supplies a head cursor with `resync` so subsequent reconnects do not repeat the same overflow.

### D3. Tool durations from the Claude adapter

Claude `tool_result` events carry `duration_ms: null`. The design shows per-tool times ("0.1s", "1m 51s") and group totals ("48s"). The UI shows no duration when the field is null; it does not derive one from event timestamps. Needed: every adapter measures call-to-result time.

### D4. Tool summaries relative to the working directory

`tool_call.summary` contains absolute paths, for example `C:\Users\…\work\hello.txt`. The design shows `playwright.config.ts`. The sidebar activity line ("Running …") repeats the same long path. Needed: summaries shorten paths under the run's cwd to relative paths, and keep `input` unchanged.

### D5. Who cancelled a run

A cancelled `run_status` doesn't say what cancelled it. Possible causes are the person, removing the agent, archiving the channel, retiring the agent, or shutdown. The design reads "run cancelled by you after 48s"; the UI shows "run cancelled after 48s". A run stopped because Lgt was quit carries error code `interrupted`; the other causes still look alike. Needed: `cancelled_by: "human" | "member_removed" | "channel_archived" | "agent_retired" | "shutdown"` on the terminal payload.

### D6. Cancelling a single tool call

The design's live tool row has a × button. No endpoint stops one tool call while the run continues, so the UI doesn't show the button. Needed, if harnesses support it:
- `POST /runs/{run_id}/tools/{tool_call_id}/cancel`;
- a `tool_interrupt` capability.

### D7. Which message is a run's final reply (implemented)

Terminal `run_status` events written by `Orchestrator._finish` always include `final_seq: int | null`. For completed Focus-on runs, it identifies the last committed agent message unless its phase is `commentary`. Unlabelled messages qualify. For completed Focus-off runs, it identifies the final message committed at completion. Runs with no final reply, failed runs, and cancelled runs use `null`. Non-terminal statuses omit the field. Older events without the field retain inline rendering.

This enables completed run threads while keeping the final reply in the channel. The backend must restart to emit the new field; existing events remain unchanged.

### Note: attachment media and the origin policy

`<img>` and download navigations send no `Origin` header, so the backend rejects them as cross-site from `http://tauri.localhost` or a dev origin. The UI fetches thumbnails and downloads with CORS from its allowed origin and displays them as blob URLs. This uses the existing endpoints as documented. The client now sends the daemon token on these fetches. Short-lived signed attachment URLs would let the webview stream large files without buffering them in memory.

Capabilities remain explicit: unsupported tool policies, resume, native inputs, or plan-limit reporting are advertised as unavailable. Agent settings are validated against those capabilities and the harness model and tool catalogs. Custom argv commands have a separate probe endpoint for their catalogs.

Everything can repeat work by weekday and time (2027-01-02). The remaining product decision is event-triggered agent posts. Voice input and theme changes remain frontend work.

This compares `Lgt Screens.pdf` with the backend as of 2026-10-08. Each gap is a backend contract to build. The frontend does not compensate for missing backend features. It does not scan every channel to derive status, keep state in localStorage that the server should own, or guess queue state from heuristics. Any state the UI shows comes from the backend through HTTP for the initial load and WebSocket frames for changes.

## Agent inference controls (implemented 2026-10-11)

Adapters expose per-model reasoning modes and defaults through the harness catalog and `GET /agents/{id}/models`. `PATCH /agents/{id}/inference` changes model or effort without changing provider, persists the result, and broadcasts an agent frame. A frosted transparent hover panel in chat renders a model selector and stepped slider from those server values. Unsupported reasoning controls are shown as automatic. Changes apply to subsequent runs; active runs retain their captured settings. See [backend reference](../docs/backend-reference.md#agent-model-and-reasoning-controls).

## Closed in this change

| UI element | Backend contract | Reference |
| --- | --- | --- |
| Channel primary selection and indicator and automatic handoff toggle | Persisted channel ownership, computed `routing_mode` / `active_task_agent_ids`, `PATCH /channels/{id}` with `primary_agent_id` and `allow_handoff`, ownership and transfer events | [backend reference](../docs/backend-reference.md#channel-changes) |
| Change working directory | `PUT /channels/{id}/cwd`, `cwd_changed` event, cold rebuild of affected sessions | [backend reference](../docs/backend-reference.md#channel-changes) |
| Remove an agent from a channel (× in the detail panel) | `DELETE /channels/{id}/members/{agent_id}`, `member_removed` / `member_added` events | same |
| Queued message, "sends when it's free", Cancel | `GET /channels/{id}/queue`, live `queue` frame, `POST /channels/{id}/messages/{seq}/cancel`, `cancel_delivery` WS command, `delivery_cancelled` event | same |
| Steer a queued message into the recipient's running turn | `steerable` on queue items, `POST /channels/{id}/messages/{seq}/steer`, `delivery_steered` event, `capabilities.steer` on harnesses | same |
| Attachments (paperclip button) | `POST /channels/{id}/attachments`, `GET`/`DELETE /attachments/{id}`, `attachments` on messages, images passed to Codex as native inputs | same |

## P0: the screens can't work without these

### 1. Harness adapters beyond Codex

The screens back coder, planner and docs with `claude`, and offer `gemini` and a custom stdio command. Today `put_agent` rejects any harness except `codex`, and `runner_factory` builds only Codex runners.

Needed:

- **Claude Code adapter.** `claude -p --output-format stream-json`, with session resume through `--resume`, interrupt, and tool and usage normalization. It should also implement `artifact_exists`.
- **Gemini adapter** with the same contract.
- **`custom` harness.** An agent-defined argv that follows a documented NDJSON protocol for messages, tool calls, usage and the terminal event.
- **A probe for each adapter** that reports which capabilities it supports: `resume`, `interrupt`, `text_delta`, `allowed_tools`, `image_input`, `usage`, `rate_limits`. The API must reject agent settings that the chosen harness doesn't support.

### 2. Harness discovery

These drive the New agent "Backing CLI" cards and onboarding step 1 ("CLIs found on this machine", "Scan again", detected / missing / install, signed in).

```
GET  /harnesses            -> [{harness, found, path, version, auth: "signed_in"|"signed_out"|"unknown",
                                capabilities, models: [{id, label, description, default}],
                                tools: [{id, label, description}]}]
POST /harnesses/scan       -> same, re-probed
```

The model list replaces the free-text `model` field and supplies the helper text ("Sonnet is the default balance of speed and depth."). Agent validation checks `model` against the harness's model list.

### 3. Tool access

The "Tool access" control and the tool sets on agent cards ("Read · Grep · Edit · Bash") need tool allowlists that the backend actually enforces. Today any non-empty `allowed_tools` is rejected.

Needed:

- **A tool list per harness**, served by `GET /harnesses`.
- **Enforcement in each adapter.** For example, Claude takes `--allowedTools`. If Codex has no equivalent, Codex reports `allowed_tools: false` and the API rejects the setting for Codex agents.
- **Validation:** the agent's tools must be a subset of its harness's tools.

### 4. Origin for the desktop shell

The gateway accepts only same-origin loopback requests. A Tauri or Electron origin (`tauri://localhost`, `file://`) or a dev server on another port gets a 403. Pick one:

- serve the built frontend from the backend's own origin, or
- add an explicit `allowed_origins` setting, checked as strictly as today's same-origin rule.

## P1: data the screens display

### 5. Agent identity and lifecycle

| Field / route | Purpose |
| --- | --- |
| `avatar: {style, seed}` | The chosen avatar: style `ember` and the seed it is drawn from. The seed defaults to `agent_id`, or a variant of it whose shape no teammate has, so renaming an agent keeps its face. |
| `hue` | Assigned by the server in creation order from the eight agent hues and fixed for life. The client never computes it. |
| `extra_args: list[str]` | "Extra CLI flags", validated per harness and passed to every run. |
| Server-generated `agent_id` | `POST /agents` should not require the client to choose an ID. |
| `POST /agents/{id}/retire` (or `DELETE`) | Removes an agent from the roster. Runs and events reference agents with `RESTRICT` foreign keys, so this should be a soft retirement with `retired_at`. |
| `dm_channel_id` on the agent | A DM channel created automatically with the agent, so "IN THE SIDEBAR" works from the moment it's created. |

### 6. Sidebar summaries and read state

Today `GET /channels` returns bare rows.

```
GET /channels -> [{...channel, members, last_activity_at,
                   preview: {seq, kind, author_id, text_excerpt},
                   unread_count, active_runs: [{run_id, agent_id, status, started_at}]}]
POST /channels/{id}/read {seq}              # read cursor stored by the server
WS {"type": "channel_summary", "channel_id": ..., ...same shape}   # on every change
```

Read cursors live in a new `read_cursors` table, so unread markers are the same in every window.

### 7. Agent status across channels

These drive the footer ("5 AGENTS · 2 WORKING"), each agent row's status dot and activity line ("Running pnpm lint…", "Writing PR note…"), and "Runs · 2 running".

```
GET /agents/status -> [{agent_id, state: "idle"|"working"|"queued"|"failed"|"done"|"needs_you",
                        active_runs: [{run_id, channel_id, started_at}],
                        activity: {kind: "tool"|"writing", summary, since} | null,
                        question: {run_id, channel_id, seq, text} | null,
                        last_failure: {run_id, error, at} | null}]
WS {"type": "agent_status", ...same shape}
GET /runs?agent_id=&channel_id=&status=active|terminal&limit=
```

### 8. Richer run lifecycle events

`run_status` payloads carry only `run_id` and `status`. Add `agent_id`, `started_at`, `ended_at` and `duration_ms`. Failures also need a structured `error`: `{code: "oom"|"signal"|"auth"|"timeout"|"harness"|..., message, exit_code, signal}`. The backend writes the human-readable failure text ("codex exited 137 (out of memory) after 2m 31s") from that record, not the client.

### 9. Normalized tool events

Codex emits raw item types (`commandExecution`, `fileChange`). The tool rows show Bash, Read, Edit and Grep with a one-line target. Each adapter should normalize to:

```
tool_call   {tool_call_id, tool: "bash"|"read"|"edit"|"grep"|"web_fetch"|..., label, summary, input}
tool_result {tool_call_id, is_error, exit_code, duration_ms, bytes, lines, truncated, output}
```

`summary` is the row text, e.g. "playwright.config.ts workers: 8 → 4". Line count is measured before truncation, because only the backend sees the full output.

### 10. Direct dispatch and primary selection

Implemented: explicit mention, primary, and skill decisions are recorded. New channels require members and an explicit primary; legacy unassigned channels expose primary selection. The model router, outside-agent suggestions, and random fallback have been removed.

### 11. Context stats

These drive the DM header ("6 messages in context · 12.4k tokens").

```
GET /channels/{id}/context?agent_id= -> {mode: "resume"|"cold", start_seq, messages_in_context,
                                          context_tokens, model_context_window, checkpoint_seq}
```

`context_tokens` comes from the harness's last reported usage. Codex reports `model_context_window` in `thread/tokenUsage/updated`. Push changes with a `context` WS frame after each run and each reset.

### 12. Usage instead of cost

The UI does not show currency. Remove `cost_usd` from the API. Adapters report token usage and the harness's own plan usage.

| Source | Codex | Claude Code |
| --- | --- | --- |
| Tokens per turn | `thread/tokenUsage/updated`: input, cached input, output, reasoning, total. The adapter currently keeps only input and output. | `result` event `usage`: input, output, cache read, cache creation |
| Plan / limit usage | `account/rateLimits/updated` notification: primary and secondary windows with `usedPercent`, `windowDurationMins`, `resetsAt`, plus `planType` | Check what `stream-json` exposes for rate limits in the pinned CLI version before relying on it |

Needed:

- **Run columns:** `tokens_cached_in`, `tokens_reasoning`, `tokens_total`.
- **A `harness_limits` table** with the latest snapshot per harness.
- **Endpoints:**

  ```
  GET /usage?group_by=agent|channel|day&since=   -> token totals
  GET /harnesses/{harness}/limits                -> latest window snapshot
  WS {"type": "usage", ...}                      -> on each update
  ```

## P2: remaining controls

| Gap | Contract |
| --- | --- |
| Search: ⌘K "Search or jump to…" and search within a channel | SQLite FTS5 over message text and tool summaries. `GET /search?q=&channel_id=&kinds=` returns channels, agents and message hits with seq anchors. |
| Run tab: logs | `GET /runs/{id}/log?tail=` for the per-run stderr log that already exists on disk. |
| Slash commands ("/ for commands") | `GET /commands` returns the server-side registry (`/new`, `/cwd`, `/cancel` …). Commands run on the server, as `/new` does today. |
| Channel management | Rename (`PATCH /channels/{id}`), unarchive. `create_channel` should also require an existing directory, as `set_channel_cwd` now does. |
| Onboarding starter agents | `GET /templates` returns presets filtered by detected harnesses and tools. `POST /bootstrap {agent_templates, cwd}` creates the agents and #general atomically. |
| Human profile ("You", "Y") | `GET /me` with a display name, editable. |
| Attachment follow-ups | Remove unsent uploads after a retention window. Add a per-channel quota. Pass PDFs and other files as native inputs where a harness supports them. Serve thumbnails for large images. |
| Proactive agent posts (#infra-alerts "Disk usage on build-02 at 91%") | Agents run today only in response to messages. Scheduled or event-triggered runs need a product decision before a contract. |

Voice input and the theme toggle belong to the frontend and need no backend work.

## Channel artefacts (2026-10-21)

Implemented filesystem-backed artefact list, content, rename/delete, HTML preview and live open notification contracts. See `docs/backend-reference.md#channel-artefacts`.
