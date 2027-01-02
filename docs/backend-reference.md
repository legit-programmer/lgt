# Backend reference

The backend supports one human, identified as `local`, shared by multiple desktop and mobile clients. HTTP and WebSocket clients connect through the same origin or an explicitly configured origin. The command entry point binds to `settings.listen_host` (default `127.0.0.1`), uses one Uvicorn worker, and disables proxy header trust. A file lock prevents a second orchestrator from opening the same data directory.

## Implemented behavior

| Component | Behavior |
| --- | --- |
| Store | SQLite with additive migrations, WAL, immutable events, per-channel sequence allocation, read cursors, FTS5 search, and a global replay cursor. |
| Orchestrator | One mailbox per channel, persistent dispatch queues, one active run per agent and channel, and a global run semaphore. |
| Codex adapter | Official SDK thread start or resume, streamed turn notifications, interruption, tool normalization, and per-turn token usage. |
| CLI adapters | Claude Code and Gemini NDJSON streams, resume, process interruption, tools, and token usage. Custom commands use the [stdio protocol](custom-harness.md). |
| Context | Shared deterministic rendering for resume and cold rebuild, edits applied at the captured boundary, reset invalidation, and checkpoint summaries. |
| Gateway | HTTP configuration and scrollback, WebSocket cursor replay, live text deltas, partial snapshots, and replay overflow resync. |
| Process host | Per-run stderr logs, bounded stdout lines, Windows Job Objects, and POSIX process groups. |
| Checkpoints | Asynchronous rolling summaries through an injected summarizer. CLI generation is enabled only by explicit configuration. |

Channels have one persistent primary agent shared by every channel participant. Unmentioned messages go directly to that primary, including after task completion and while it is busy. New channels require at least one member and an explicitly selected primary. Channels without an eligible primary reject conversation sends until a member is selected. Independent overlapping tasks keep using the primary. Routing remains immediate. A busy recipient gets durable queued work; messages with the same recipient and task owner coalesce into its next turn. Handoff requests get separate turns so acceptance cannot transfer other queued tasks. The session advances to the captured `delta_end_seq` after the terminal event commits.

Ownership changes only on explicit user selection or accepted handoff. A single mention selects that agent; for multiple explicit mentions, the last recipient is remembered as primary and all receive work. Delegated runs and deliveries count toward their parent task owner. All transitions commit through the channel mailbox, with version checks preventing delayed handoffs from superseding a newer selection.

The Codex SDK receives `ApprovalMode.deny_all`, whose wire value is `approvalPolicy: never`, together with `Sandbox.full_access`. Claude specialist agents with a tool allowlist receive `--tools`, `--allowedTools`, `--permission-mode dontAsk`, and an MCP deny rule. Other Claude agents bypass interactive permissions. Gemini agents use `--approval-mode yolo`. The Claude summarizer receives `--tools ""` and `--dangerously-skip-permissions`. Its Codex fallback receives `--dangerously-bypass-approvals-and-sandbox`.

Harness capabilities determine which settings the API accepts. Codex and Gemini report `allowed_tools: false`; a nonempty allowlist is rejected. Claude tool IDs must be a subset of its advertised tools. Custom commands declare their enforced capabilities in a probe. No agents are seeded automatically. Scheduled or event-triggered agent posts remain a product decision.

## Desktop daemon

The Tauri shell starts or reconnects to the backend before the initial workspace load. It launches `python -m lgt --config <absolute-path> --port 0 --daemon` as a detached process without a console. `--daemon` runs the server in the foreground internally; the launcher owns detachment.

After application startup and socket binding succeed, the server atomically writes `data_dir/daemon.json`:

```json
{"pid":1234,"port":49152,"api_version":1,"token":"<per-launch-secret>","started_at":"2026-10-10T00:00:00+00:00"}
```

The descriptor has owner-only access on POSIX and a protected owner-and-SYSTEM DACL on Windows. The shell verifies the application, API version, and PID with an authenticated health request before reusing it. The existing workspace lock remains authoritative for duplicate launches. Shutdown removes only the current daemon's descriptor, before releasing that lock.

In daemon mode, every HTTP request except an allowed CORS preflight requires `Authorization: Bearer <token>`. This includes health, attachments, and API documentation. The per-launch token is accepted only from a loopback peer; persistent paired-device credentials work locally and remotely when remote listening is enabled. Missing or invalid credentials return `401 unauthorized`. Origin checks still apply. The first WebSocket frame must include the token within five seconds; authentication failure closes the socket with code 1008 before replay or snapshots.

`POST /shutdown` requires the local launch token over loopback, returns `{"status":"stopping"}`, and requests graceful shutdown. The runtime stops active runs, which end `cancelled` with error code `interrupted`, and closes SQLite. On the next start Everything hears which of its tasks were cut off. Closing the desktop window preserves the background server. The sidebar's **Quit Lgt** action shuts down the managed daemon and exits the shell. Paired and explicitly external clients do not shut down the backend.

Logs rotate at 5 MiB with three backups in `data_dir/logs/daemon.log`. Manual loopback startup without `--daemon` retains the unauthenticated local API; device administration and `/shutdown` return 404. Non-loopback startup automatically enables daemon mode. Constructing a remote gateway without daemon authentication is rejected.

## Device pairing and remote access

Remote access reuses the same gateway and orchestrator. The daemon establishes no outbound tunnel or relay. Clients need a route to the advertised origin, for example over a private VPN or an independently configured HTTPS reverse proxy. Browser origins must be explicitly allowed; pairing does not grant CORS access.

Configure these settings, then restart the daemon:

```json
{
  "listen_host": "0.0.0.0",
  "listen_port": 8000,
  "advertised_url": "http://workspace-vpn-host:8000",
  "allowed_origins": ["http://tauri.localhost", "tauri://localhost", "http://localhost:1420"]
}
```

This is a fragment of the existing `settings` object. The advertised address must be reachable from the client; the wildcard listen address is not a destination. Use an encrypted network for HTTP, or an HTTPS endpoint. Only IPv4 loopback and wildcard listeners are supported, so local administration remains reachable at `127.0.0.1`. `--port` overrides the configured port. Choose a stable port for direct connections; an ephemeral port needs external routing that tracks it. HTTPS termination, VPN setup, router forwarding, and client scanning are separate from the daemon.

All `/devices` routes require the current daemon launch token and an actual loopback peer. Device tokens cannot administer devices even when used locally. Forwarding headers never authorize local administration. A local reverse proxy still presents a loopback peer, but a remote device's credential does not become an administrator credential.

`POST /devices` accepts `{"name":"iPhone"}` and returns `201` with `Cache-Control: no-store`:

```json
{
  "device": {
    "device_id": "<generated-id>", "name": "iPhone", "created_at": "<UTC timestamp>",
    "last_used_at": null, "revoked_at": null
  },
  "pairing": {
    "type": "lgt-device", "version": 1, "url": "http://workspace-vpn-host:8000",
    "device_id": "<generated-id>", "name": "iPhone", "token": "<device-credential>"
  }
}
```

Encode the `pairing` object as JSON in the QR code. The credential has the prefix `lgt_device_` followed by 43 base64url characters generated from 32 random bytes. The phone stores this payload in local storage. It verifies `GET /connection` using `Authorization: Bearer <device-credential>`; the response is `{"device_id":"<generated-id>","local_admin":false}`. The local launch token receives `{"device_id":null,"local_admin":true}`. Manual development mode reports `false`.

The QR grants access directly and is not single-use or expiring. The raw credential is returned once and only its SHA-256 hash is persisted in `devices`. Listing and renaming never expose it. A name is trimmed and must contain 1–100 printable characters. Missing remote-listening or advertised-address configuration returns `409 pairing_unavailable` without creating a device.

Every HTTP request, including media, sends the credential in the Authorization header. WebSockets initially send `{"last_id":null,"token":"<device-credential>"}` as the first frame. Credentials never go into URLs. Client implementations should disable redirects for authenticated fetches and send credentials only to the selected backend origin.

`GET /devices` returns public device records, including revoked ones. `PATCH /devices/{id}` accepts `{"name":"Work phone"}`. `POST /devices/{id}/revoke` returns the device with `revoked_at` set; repeating it is idempotent. Revocation immediately rejects subsequent HTTP requests and WebSocket handshakes and closes every existing socket for that device with code 1008, including idle sockets. Other devices stay connected. Previously accepted workspace actions and agent runs continue. Credentials and revocations survive restarts; `last_used_at` updates at most once per minute on authenticated HTTP requests and socket handshakes.

All devices act as the same workspace human. Read cursors, profile, agents, history, and channel state are shared, not per-device user accounts.

## Agent model and reasoning controls

Agents include `reasoning_effort: string | null`, persisted in SQLite. Null uses the provider default. Creation accepts this field. Full replacement preserves an omitted effort when the model and provider are unchanged.

Every model in `GET /harnesses`, custom probe responses, and `GET /agents/{agent_id}/models` includes `reasoning_modes: [{id, label, description}]` and `default_reasoning_effort: string | null`. Modes are ordered for the UI slider. An empty list means the adapter cannot configure reasoning for that model. The desktop displays these values without inventing levels.

`PATCH /agents/{agent_id}/inference` accepts only `model` and `reasoning_effort`; at least one field is required:

```json
{"model":"gpt-5.4","reasoning_effort":"high"}
```

The model must belong to the current agent's catalog. A non-null effort must appear in that model's reasoning modes. Unknown models, unsupported efforts, and retired agents return 400. Unknown agents return 404. Empty bodies, null or empty models, invalid field types, and provider or other extra fields return 422. Invalid requests leave configuration unchanged.

When a different model is supplied without an effort, the backend selects that model's default effort. An effort-only update keeps the model. Explicit null restores the provider default. The response is the saved agent; the server also broadcasts the existing `agent` WebSocket frame. All unrelated fields, including provider, tools, prompt, avatar and working directory, are preserved.

Active runs retain the agent configuration captured at dispatch. Changes affect subsequent runs across all channels. An explicit effort participates in the session fingerprint, so changed model or reasoning settings rebuild context cold on the next run; existing null-effort fingerprints remain compatible.

Codex modes and defaults come from its SDK model catalog and are passed as turn effort. Claude modes depend on the installed CLI's `--effort` support and the resolved model family; unknown or older configurations advertise no modes. Claude uses `--effort` for each configured run. Gemini's current adapter advertises no modes because its installed CLI has no supported isolated per-run reasoning override. Custom harnesses can advertise modes through their probe and receive the effort in the turn request. See [custom harness protocol](custom-harness.md).

## Skill discovery and invocation

`GET /channels/{id}/skills` discovers the current workspace's installations across the Codex and Claude adapters. It returns `{channel_id, kind, skills, errors}`. Each skill contains `skill_id`, `name`, `description`, `harness`, `path`, `scope`, `plugin_id`, `enabled`, `required_tools` (array or null), `unavailable_reason`, `agents`, `eligible_agent_ids`, `default_agent_id`, `recommended_agent_id`, `status` (`ready`, `choose_agent`, `unavailable`), and `reason`. Each candidate has `agent_id`, `handle`, `in_channel`, `eligible`, `reason`, and `reason_code` (`harness_mismatch`, `tools`, `unavailable`, or null). Discovery errors identify the harness and message; a failed adapter does not hide another adapter's skills. IDs identify installations, including their harness, path, scope, and plugin; matching display names are not merged across harnesses.

Codex uses the pinned SDK's typed `skills/list` request with the channel cwd and `forceReload: true`, including native enabled state and plugin provenance. Claude scans user skills/legacy commands under `CLAUDE_CONFIG_DIR` (defaults to `~/.claude`), project directories from cwd through its ancestors, and applicable user/project/local installations from `plugins/installed_plugins.json`. Effective `enabledPlugins` settings honor project and local overrides. Project definitions take precedence over broader definitions. Plugin skill names use their native namespace. Disabled and non-user-invocable skills are visible but unavailable. Multiple enabled Claude plugin installations with the same native skill name retain separate source IDs but are unavailable until the duplicate is disabled, because Claude's native tool selects by name. Gemini and custom harness skill adapters are not implemented.

`POST /channels/{id}/skills/invoke` accepts `{skill_id, agent_id?, arguments?, attachments?, reply_to_seq?, reply_selection?}` and returns the appended message (201). Only the ID is accepted as installation identity; clients cannot supply a path, source, or permission claim. If the primary is eligible it is the default. Otherwise the request must explicitly select an eligible member; another member is recommended by the menu but never silently selected. DMs can execute only through their own agent. Outside agents must be explicitly added to a channel first. Invocation appends a human message with a `skill` snapshot (installation metadata plus `arguments` and `agent_id`) and a `routing_decision` with `method`/`reason_code: "skill"`. It preserves channel ownership. Explicit skills execute in separate turns; they do not coalesce with other skill invocations or ordinary messages.

Both acceptance and execution recheck availability, harness, membership, enabled state, and tool requirements. Agents with a Claude allowlist must explicitly allow the native `Skill` tool. Requirements beyond invocation can be declared in `SKILL.md` frontmatter:

```yaml
lgt:
  required_tools: [Read, Write]
```

Absent requirements remain unknown; an empty array explicitly declares none. Claude's `allowed-tools` field grants tools within a skill and is not interpreted as a requirement. Preflight compares declared tools with the configured agent allowlist. Runtime restrictions remain enforced by the harness; the app never widens an agent's tool policy to invoke a skill. Claude receives instructions to invoke its native `Skill` tool, preserving argument expansion and plugin behavior. Codex receives a native `SkillInput` for the exact installation. Claude terminal `permission_denials` produce a failed run with error code `permission`, even if its result otherwise reports success. Queued installations that disappear or become incompatible fail with `skill_unavailable`; their terminal `run_status` includes the invocation snapshot. The UI offers agent settings and an explicitly selected executor for retry.

`/` and `/list` show the live skill catalog in the desktop composer. `/list` sent through the message API appends a system notice containing the catalog without invoking a model; it cannot include attachments or reply metadata. Manually typed `/<name> [arguments]` uses the same backend validation. Ambiguous names require menu selection or `/<harness>:<name>`; explicit recipients can select exactly one executor. Backend switches and agent creation go through the existing agent form. Changes to an agent's harness or custom command are blocked until its active runs stop or finish. Session fingerprints force a cold rebuild on the new backend using the stored transcript; provider-native session state does not transfer.

## HTTP API

| Method | Path | Result |
| --- | --- | --- |
| GET | `/health` | `{status: "ok", application: "lgt", api_version: 1, pid}`. |
| POST | `/shutdown` | Token-protected graceful shutdown in daemon mode. |
| GET | `/connection` | Authenticated device identity and local-administration capability. |
| GET, POST | `/devices` | Local administration: list devices or create a named credential and QR payload. |
| PATCH | `/devices/{device_id}` | Local administration: rename a connection. |
| POST | `/devices/{device_id}/revoke` | Local administration: revoke access and disconnect its sockets. |
| GET | `/harnesses` | Detected CLI paths, versions, auth state, capabilities, model choices, and tools. |
| POST | `/harnesses/scan` | Refresh CLI discovery. |
| POST | `/harnesses/custom/probe` | Probe custom `command` and optional `extra_args` argv before model and tool selection. |
| GET | `/harnesses/{harness}/limits` | Latest plan-limit snapshot, or null when unavailable. |
| GET, POST | `/agents` | List or create agent configuration. |
| GET | `/agents/status` | Agent state, active runs across channels, activity, and last failure. |
| GET, PUT | `/agents/{agent_id}` | Read or replace agent configuration. |
| GET | `/agents/{agent_id}/models` | Model choices and reasoning modes for this agent, including its custom command catalog. |
| PATCH | `/agents/{agent_id}/inference` | Update model and/or reasoning level while preserving the provider. |
| POST, DELETE | `/agents/{agent_id}/retire`, `/agents/{agent_id}` | Soft retirement. The POST uses the `/retire` path; DELETE uses the agent path. |
| GET, POST | `/channels` | List or create channels and DMs. |
| PATCH | `/channels/{channel_id}` | Update `name`, `allow_handoff`, `primary_agent_id`, `focus_mode`, or `checkpoint_mode`; at least one field is required. |
| POST | `/channels/{channel_id}/unarchive` | Restore an archived channel. A retired agent's DM stays archived. |
| POST | `/channels/{channel_id}/read` | Advance the server read cursor with `{"seq": 12}`. |
| GET | `/channels/{channel_id}/context?agent_id=` | Session mode, message count, reported context tokens, window size, and checkpoint. |
| GET | `/channels/{channel_id}/skills` | All discovered skill installations with sources, executor eligibility, defaults, and discovery errors. |
| POST | `/channels/{channel_id}/skills/invoke` | Validate an installation and chosen executor, then append and dispatch its invocation. |
| GET, POST | `/channels/{channel_id}/members` | Read members or add an agent. |
| GET | `/channels/{channel_id}/events` | Scrollback, with `before_seq`, `after_seq`, and `limit`. |
| GET | `/channels/{channel_id}/runs` | Runs in a channel. |
| GET | `/runs/{run_id}` | Run status and usage. |
| GET | `/runs?agent_id=&channel_id=&status=&limit=` | Recent runs. Status is `active` or `terminal`; limit defaults to 100 and is capped at 500. |
| GET | `/runs/{run_id}/log?tail=` | Last stderr lines. Tail defaults to 200 and is capped at 10000. |
| GET | `/usage?group_by=&since=` | Token totals by `agent`, `channel`, or `day`. Since accepts an ISO date or timestamp. |
| GET | `/search?q=&channel_id=&kinds=` | Matching channels, agents, and messages with sequence anchors. Every word of `q` must start a word of the message, in any order; words in double quotes stay together. Messages with the words exactly as typed come first, then the newest. Kinds is a comma-separated filter. |
| GET | `/commands` | Server command registry: `/new`, `/cwd`, `/cancel`, and `/list`. |
| GET | `/templates` | Starter presets filtered by detected harnesses, models, and tools. |
| POST | `/bootstrap` | Atomically create `agent_templates` and #general in the supplied existing `cwd`, with explicit `primary_agent_template` from those templates. |
| GET, PATCH | `/me` | Persistent local display name. PATCH accepts `{"display_name": "..."}`. |
| GET, PATCH | `/workspace/settings` | Workspace preferences: the checkpoint summarizer and the configured checkpoint limits. PATCH accepts `{"checkpoint_summarizer": {"harness": "claude" \| "codex", "model": "..." \| null}}`; see [Configuration](#configuration). |
| GET | `/connections?refresh=` | [Connected apps](#connected-apps). `refresh=true` asks Composio first. |
| PUT, DELETE | `/connections/key` | Local administration: check and save the person's Composio project key (`{"key": "..."}`), or remove it. |
| POST | `/connections/{service_id}/connect` | Start a sign-in. Returns `{url, connections}`; the person finishes at `url`. |
| PATCH, DELETE | `/connections/{service_id}` | Set `{"access": "read" \| "full"}`, or disconnect the app. |
| GET, PATCH | `/finished-work` | Workspace review inbox. PATCH accepts `{"enabled": true}` or `{"enabled": false}`; returns the full inbox state. |
| POST | `/finished-work/{run_id}/review` | Mark an eligible terminal run reviewed (idempotent); returns the updated inbox state. |
| POST | `/runs/{run_id}/cancel` | Cancel a run. |
| POST | `/channels/{channel_id}/messages` | Append a human message and dispatch or queue work. |
| POST | `/channels/{channel_id}/reply-preview` | Resolve a bounded text-only reply quote without writing an event. |
| PATCH | `/channels/{channel_id}/messages/{seq}` | Append an edit or deletion event. |
| GET | `/saved-messages` | The workspace owner's current saved messages across accessible conversations. |
| PUT, DELETE | `/channels/{channel_id}/messages/{seq}/saved` | Save or unsave the original message, idempotently. |
| DELETE | `/channels/{channel_id}/members/{agent_id}` | Remove an agent, cancel its pending deliveries and active runs in the channel. |
| PUT | `/channels/{channel_id}/cwd` | Move the channel to an existing absolute directory, or `{"cwd": null}` for its managed directory. |
| GET | `/channels/{channel_id}/queue` | Pending deliveries: messages awaiting an available agent. |
| POST | `/channels/{channel_id}/messages/{seq}/cancel` | Cancel a message's pending deliveries, optionally `{"agent_ids": [...]}`. |
| POST | `/channels/{channel_id}/messages/{seq}/steer` | Steer a queued message into its busy recipient's running turn, optionally `{"agent_id": "..."}` (ID or handle; required when the message is queued for several agents). Returns the `delivery_steered` event. |
| POST | `/channels/{channel_id}/attachments?filename=` | Upload one file as the raw body. `Content-Type` is its media type. |
| GET | `/attachments/{attachment_id}` | Download a file. Only PNG, JPEG, GIF and WebP are served inline. |
| GET | `/attachments/{attachment_id}/meta` | Attachment metadata. |
| GET | `/attachments/{attachment_id}/thumbnail` | A bounded JPEG thumbnail for supported image uploads. |
| DELETE | `/attachments/{attachment_id}` | Discard an attachment that was never sent. |
| POST | `/channels/{channel_id}/new` | Reset context and cancel pending deliveries from the previous context. |
| POST | `/channels/{channel_id}/archive` | Archive a channel without deleting its directory. |

`/docs` contains generated request schemas. Human messages accept `text`, optional `mentions` and optional `attachments` (attachment IDs). A message needs text, attachments or both. Mentions can contain agent IDs or handles. When the field is omitted, the backend extracts known `@handles` from the text. An explicit list controls dispatch. DMs always dispatch their single agent.

Text mentions match a channel member's exact handle first. If an unmatched token ends in a colon or period, the backend tries the handle without that final character. Explicit `mentions` entries require an exact member ID or handle.

For **Send once to** in a regular channel, pass `send_once_to` with one current, non-retired member's agent ID. The selected agent is the sole recipient, including when busy. This overrides inline mentions, the `mentions` field and automatic reply-author routing for that message. The text and any valid reply snapshot and attachments are retained. An invalid target or use in a DM or with a slash command returns `400 invalid_request` before appending the message or binding attachments.

Replies also accept `reply_to_seq` (a positive message sequence in this channel) and optional `reply_selection` (nonempty text selected from the rendered message). Omit `reply_selection` to quote the whole message. The desktop restricts selections to one message's text body; rendered Markdown selections are provided by the client as user input. The backend validates the source, applies current edits, rejects deleted messages, and snapshots text only, excluding tool events, attachments and nested reply metadata. The quote is capped at 4,000 Unicode characters including the final `\ntruncated..` marker when shortened. This is a character budget, roughly 1,000 tokens for English; other languages and code can use more tokens.

`POST /channels/{channel_id}/reply-preview` accepts `{"reply_to_seq": 12, "reply_selection": "optional excerpt"}` and returns the same quote shape that send stores in `payload.reply`: `{"seq": 12, "author_id": "...", "author_kind": "agent", "author_handle": "builder", "text": "...", "truncated": false, "selected": true}`. `payload.text` remains the actual reply. Sending resolves the source again inside the channel mailbox. Later edits/deletions do not rewrite a sent quote. Quotes appear as labeled reference context in cold and resumed prompts, including after resets/checkpoints, and in channel `assigned_messages`.

Replying to an agent targets its author and selects it as channel primary. Explicit recipients or known `@mentions` in the actual reply override that automatic recipient; quoted mentions never route work. An empty explicit recipient list still uses the reply author. Replies to human messages use normal channel routing. An unavailable source agent causes an error, allowing the desktop to retain the draft. Slash-command text in a reply is delivered as message text.

## Agent identity and harness choices

`POST /agents` accepts an optional `agent_id`. Omitting it generates a ULID. The response includes `avatar`, `hue`, and `dm_channel_id`. The avatar defaults to `{"style": "ember", "seed": agent_id}`. If a teammate already has the shape that seed draws, the server uses `agent_id~1`, `agent_id~2` and so on until the shape is free, or as rare as possible past eight agents. Databases from before this default turn their `critters` and `bottts` avatars into Embers once, on first open. Hue is a fixed index from 0 through 7, assigned in creation order to violet, sky, pink, green, lime, plum, indigo, and sand. Renaming preserves identity and the DM.

`model` must match an advertised harness model ID. `claude_code` is an alias for `claude`. `command` is an argv array for custom agents. `extra_args` accepts only flags that the adapter validates; protocol, model, and tool-policy overrides are rejected. A retirement sets `retired_at`, removes memberships from active and archived regular channels, cancels deliveries and runs, and archives the DM. Repeating the request resumes any incomplete cleanup. Historical runs and events retain their agent references.

The harness catalog reports `resume`, `interrupt`, `text_delta`, `allowed_tools`, `image_input`, `usage`, and `rate_limits`. Auth can be `signed_in`, `signed_out`, or `unknown`. Unknown means that discovery has no reliable read-only auth result. Missing CLIs appear with `found: false`.

## Sidebar, context, and usage

`GET /channels` returns each channel with `members`, `last_activity_at`, a `preview`, `unread_count`, and `active_runs`. The preview contains `seq`, `kind`, `author_id`, and `text_excerpt`. Edits change previews and search hits; deletions hide the original text. Unread counts include agent messages after the local read cursor. Read cursors advance monotonically and survive restarts.

Channels also persist `primary_agent_id` (nullable), `ownership_version` (monotonically increasing), and `allow_handoff` (defaults to true for new and existing channels). Summaries include backend-computed `routing_mode: "primary" | "unassigned" | "dm"` and `active_task_agent_ids`, covering active runs and pending agent deliveries. `primary_agent_id` retains the last assignment even if that agent leaves or retires; such an unavailable primary reports `unassigned` until the next explicit selection. These fields arrive through `channel_summary` frames and survive reconnects and restarts. DMs retain their single-recipient behavior. The desktop displays the current destination and a channel action to enable or disable ownership handoffs.

`GET /agents/status` returns `idle`, `working`, `queued`, `failed`, `done`, or `needs_you`. After a completed run, the agent is `done` until the person's read cursor reaches the run's final reply (`final_seq`), then `idle`. It is `needs_you` instead when that reply ends with a question and is not addressed to another agent or to Everything, or when it carries Everything's question card, proposals, changes or held work; code and quotes don't count as a question. A reply on a task Everything handed out is `done`, because Everything hears it and asks the person itself. `question` holds what is asked, as `{run_id, channel_id, seq, text}`, or null. It stays while the agent is `working` or `queued` on something else, until the reply is read or a later run ends. Runs without a final reply, and replies in archived channels, leave the agent `idle`. An activity has `kind`, `summary`, and `since`. A terminal `run_status` includes `agent_id`, `started_at`, `ended_at`, and `duration_ms`. Failure errors contain `code`, `message`, `exit_code`, and `signal`. The server supplies the human-readable failure `text`.

Activity kinds are `tool`, `writing`, and `working`. Focus-off runs report generic `working` activity without tool details.

Terminal `run_status` events written by `Orchestrator._finish` always include `final_seq: int | null`. For completed Focus-on runs, it identifies the last committed agent message unless its phase is `commentary`. Unlabelled messages qualify. For completed Focus-off runs, it identifies the final message committed at completion. Runs with no final reply, failed runs, and cancelled runs use `null`. Non-terminal statuses omit the field. Older events without the field retain inline rendering.

Tool calls contain `tool_call_id`, normalized `tool`, `label`, `summary`, and `input`. Results contain `tool_call_id`, `is_error`, `exit_code`, `duration_ms`, `bytes`, `lines`, `truncated`, and `output`. Byte and line counts describe the full output before truncation.

Images a tool returns as base64 content blocks (MCP `{"type": "image", "data", "mimeType"}`, Anthropic `{"type": "image", "source": {"type": "base64", ...}}`, either inside a JSON-encoded text block, or the bare base64 `result` of a Codex `imageGeneration` item) are stored as attachments bound to the `tool_result` event. The result then carries `images: [{attachment_id, filename, media_type, size_bytes}]`, and `output` keeps an `[image: image/png, 812 KB]` line in each image's place. They are served by `GET /attachments/{id}` and `/thumbnail` like message attachments. Only PNG, JPEG, GIF and WebP are kept, identified by their file signature. Images over `attachment_max_bytes` or the channel's remaining `attachment_channel_quota_bytes` are dropped and counted in `images_omitted`. Focus-off runs don't log tool results, so their images aren't kept.

Codex resumes sessions with `include_turns=False` (`excludeTurns: true` on the wire). Historical turns are omitted from the resume response, while native model context is retained. Failed or cancelled resumes during startup invalidate session reuse; the next attempt rebuilds from retained channel history. Host limit errors are forwarded to SDK stderr and appear in the run failure message.

Codex runs through `lgt/sdk_host.py`, which refuses app-server lines over `ndjson_line_limit`. A longer line holding images is spooled to disk up to `ndjson_line_limit + 2 × attachment_max_bytes`. Its images are written to the run's spool directory and replaced by `lgt-spool:` markers, and the shrunken line is forwarded. A line that is still too long, or has no images, still fails the run. Failure messages are cut to 500 characters, so a quoted protocol line no longer fills the failure card.

Focus-off runs append one `tool_summary` at termination when tools were used: `{"author_handle":"coder","tools":{"bash":1,"read":2},"total":3}`. It has the run ID and agent author. It contains names/counts only, with no arguments, outputs, or expandable tool records. Context rendering uses the same condensed tool line as Focus-on history.

Mention routing writes `method: "mention"`, `reason_code: "mention"`, and `reason: "explicit mentions"`. Direct primary delivery uses `method: "primary"` and `reason_code: "primary"`. Explicit skill invocation uses `method` and `reason_code: "skill"`, preserving primary ownership. A one-time send records the recipient in `payload.send_once_to` and uses `method` and `reason_code: "send_once"`. It leaves the primary and its ownership version in place. Historical router decisions remain in the append-only log.

Context reports `mode`, `start_seq`, `messages_in_context`, `context_tokens`, `model_context_window`, and `checkpoint_seq`. Usage and window fields are null when the harness has not reported them for the current context. A reset invalidates the previous context usage. Multi-agent channels require `agent_id` on this endpoint.

New `context_checkpoint` events include `covers_through_seq` for the summarized prefix, `edits_through_seq` for the latest sequence considered for edits, and `summary`. Earlier checkpoint events may omit `edits_through_seq`.

Run token counters are `tokens_in`, `tokens_out`, `tokens_cached_in`, `tokens_cache_creation`, `tokens_reasoning`, and `tokens_total`. `cost_usd` is absent from API responses. `/usage` returns rows with the group key (`agent`, `channel`, or `day`), `run_count`, and those token totals. Plan-limit snapshots are stored independently per harness.

## Saved messages

`GET /saved-messages` returns a newest-save-first array:

```json
[
  {
    "channel_id": "…", "seq": 12, "saved_at": "2026-12-14T12:00:00Z",
    "channel_name": "general", "channel_kind": "channel", "archived_at": null,
    "author_kind": "agent", "author_id": "…", "author_name": "builder",
    "text_excerpt": "Current message text (up to 240 characters)"
  }
]
```

`PUT /channels/{id}/messages/{seq}/saved` saves a human or agent message, and
`DELETE` of the same route removes its save. Both return 204 with no body.
Repeated saves keep the original save time and repeated unsaves are no-ops.
Missing or deleted messages and non-message events cannot be saved (404).
Membership is required for either operation, including archived conversations.
All authenticated devices share the same owner list; it persists across daemon
restarts. Only references are stored. The list resolves the current message text
and channel membership on each read; deleted or inaccessible messages are omitted.
Saving/unsaving does not append conversation events, dispatch agents, or modify
their context. The Saved screen navigates to the original channel and sequence
(including a run's thread); archived history opens read-only without unarchiving.

## WebSocket frames

The socket path is `/ws`. In daemon mode the first client frame contains a cursor and launch or device token:

```json
{"last_id": null, "token": "<launch-or-device-token>"}
```

Manual loopback mode omits `token` and sends only `last_id`.

Use `last_id: null` for a fresh connection: the server subscribes and captures the current durable head without yielding, then sends `{"type":"cursor","last_id":n}` before snapshots and live events, without replaying history. The client retains that cursor even when it is zero. Refresh any timelines loaded before this acknowledgment to close the HTTP/socket startup gap; history uses the paginated events endpoint.

On reconnect, send the last acknowledged integer `last_id` to replay only missed events. Explicit `last_id: 0` still requests replay from the beginning for older clients. When replay exceeds `replay_cap`, `resync` includes `last_id` at the captured head; retain it and reload state over HTTP. Live queue overflow still sends `resync` without a cursor and closes with 1013, preserving missed-event replay on reconnect.

The server captures replay rows, partial snapshots and queue snapshots before sending frames. Durable events have this envelope:

```json
{"type": "event", "event": {"id": 1, "channel_id": "...", "seq": 1, "kind": "message", "payload": {"text": "hello", "mentions": []}}}
```

The event object also includes its timestamp, author, run, chain, and hop fields. Agent payloads capture `author_handle` so an agent rename does not change an existing prompt's rendered author labels. Other server frames are:

```json
{"type": "delta", "run_id": "...", "channel_id": "...", "text": "chunk"}
{"type": "partial_snapshot", "run_id": "...", "channel_id": "...", "text": "partial response"}
{"type": "queue", "channel_id": "...", "items": [{"queue_id": 1, "event_seq": 4, "agent_id": "...", "state": "awaiting_agent", "created_at": "...", "steerable": true}]}
{"type": "cursor", "last_id": 123}
{"type": "resync", "channels": ["..."], "last_id": 123}
{"type": "error", "error": {"code": "invalid_command", "message": "..."}}
```

Client commands use a `type` field:

```json
{"type": "send_message", "channel_id": "...", "text": "hello", "mentions": ["agent_id"], "attachments": ["attachment_id"]}
{"type": "send_message", "channel_id": "...", "text": "explain this", "reply_to_seq": 12, "reply_selection": "optional excerpt"}
{"type": "send_message", "channel_id": "...", "text": "please review", "send_once_to": "agent_id"}
{"type": "edit_message", "channel_id": "...", "target_seq": 1, "text": "updated"}
{"type": "cancel_run", "run_id": "..."}
{"type": "new_context", "channel_id": "..."}
{"type": "cancel_delivery", "channel_id": "...", "target_seq": 4, "agent_ids": ["agent_id"]}
```

A `queue` frame carries a channel's full list of pending deliveries whenever it changes. An empty list means nothing is pending. After cursor replay (or a replay-overflow `resync`), the socket sends one authoritative `queue` frame for every subscribed channel, including channels with an empty queue. On a fresh connection these follow the cursor acknowledgement. New deliveries always target a specific agent.

After replay, the server sends current `channel_summary`, `agent_status`, `context`, `usage`, available `harness_limits`, `me`, `workspace_settings`, `finished_work`, `saved_messages`, [`everything`](#everything) and [`connections`](#connected-apps) frames. These snapshots are captured before replay is sent. Live changes use the same frame types. `channel_summary`, `agent_status`, and `context` flatten their HTTP object into the frame beside `type`. A `usage` frame carries a run's token counters or grouped `totals`; a limits update includes `harness` and `limits`. An `agent` frame announces creation, configuration changes, or retirement. Global agent, usage-limit, profile, and workspace-settings updates reach every connected window. A `{"type":"saved_messages","items":[...]}` frame after replay and after bookmark, edit/deletion, or metadata changes replaces the owner’s complete Saved list; it is resolved at socket send time, including an empty list. `workspace_settings` flattens the `GET /workspace/settings` object beside `type` and is published after each successful PATCH.

A deletion uses `deleted: true` in `edit_message`. Commands produce durable event frames. Errors produce an error frame. Text deltas are live only. A subscriber whose live buffer overflows receives `resync` and closes with code `1013`.

## Finished work inbox

`GET /finished-work` returns `{"enabled": false, "items": []}` until opted in. When enabled, `items` lists unreviewed terminal runs newest completion first, across the human's non-archived channels and DMs, one record per run:

```json
{"enabled": true, "items": [{
  "run_id": "...", "channel_id": "...", "channel_name": "general",
  "channel_kind": "channel", "agent_id": "...", "agent_handle": "builder",
  "status": "completed", "ended_at": "2026-12-14T12:00:00Z",
  "anchor_seq": 19, "has_reply": true
}]}
```

Statuses are `completed`, `failed`, and `cancelled`. For a completed run, `anchor_seq` points at its terminal event's `final_seq` (older inline runs use their last non-commentary reply). If there is no reply, it points at the initiating human message instead and `has_reply` is false. Failures and cancellations point at their terminal status event.

The queued run-status event records `inbox_trigger_seq`: an ordinary human message delivered at dispatch, or null for agent-generated turns and explicit skill invocations. A coalesced turn qualifies once if it delivered at least one ordinary human message. A later steered input does not change the run's origin. Older runs without the field qualify only if their recorded trigger is an ordinary human message, not merely because their chain began with one.

The preference is saved in `workspace_settings` (missing means off); review records are keyed by human and run, independently of read cursors. Enabling includes eligible history, disabling hides the list without clearing reviews; archiving hides a conversation's runs until it is reopened. An inaccessible, nonterminal, or otherwise ineligible run cannot be marked reviewed. All routes use existing workspace authentication and membership rules. A disabled inbox rejects review actions.

The authoritative `finished_work` WebSocket frame flattens the GET object beside `type`. It replaces the whole list (including empty lists) at connection/reconnection after replay, and on preference changes, reviews, terminal events and conversation metadata changes. Clients never infer review state from unread counts or replayed run events.

## Channel changes

**Focus mode.** Channels and DMs persist `focus_mode: boolean`, defaulting to `false` for new and migrated records. `PATCH /channels/{id}` with `{"focus_mode": true}` enables full streaming. The saved value is returned on channels and `channel_summary` frames; a `channel_changed` event includes the requested `focus_mode`. The desktop toggle applies to new turns; running turns retain the mode captured at dispatch.

With Focus on, agent text deltas, messages, tool calls and tool results retain their existing streaming and storage behavior. With Focus off, deltas and raw tools are discarded before logging or publishing. Intermediate completed text is held only as a possible final reply in memory and replaced as work continues. Only the final reply is committed after successful run termination, along with tool counts. A steered run can answer, then continue to handle the steering input; that earlier answer is committed as its own reply when the run continues. Questions use ordinary final chat replies. Failure/cancellation status stays visible; incomplete replies are discarded. Transfers dispatch from the committed final reply. Usage, run status, queue and channel state continue to update.

Codex message phases distinguish `commentary` from `final_answer`. Claude uses the terminal result text when supplied. Gemini retains the final text after its last tool activity. For adapters without a terminal reply or phase metadata, the last completed message after the last tool activity is the final-reply fallback. Explicit commentary never becomes the final reply. Focus-off turns always rebuild from the retained channel log/checkpoint, and their native sessions are not reused. This prevents intermediate text and raw tools in CLI sessions from leaking into later turn context. A mode change also invalidates native session reuse. Existing Focus-on history remains intact; switching on cannot recover activity discarded while Focus was off.

**Creation and primary selection.** `POST /channels` requires nonempty `agent_ids` and a `primary_agent_id` that identifies one of those active members for a regular channel. DMs keep their single-agent behavior. `PATCH /channels/{id}` accepts `primary_agent_id` to select an active member, including for an existing channel with an unavailable primary. Message and skill sends require an eligible primary before any conversation event is appended.

**Agent transfers.** Every channel turn includes current ownership, handoff policy, member handles/IDs/descriptions, and the messages assigned to this turn in `<channel_routing>`. Agents can include a transfer mention in normal prose through any harness:

```text
Okay, I have read your requirements. <@coder_agent_id:handoff> Please implement the change.
<@reviewer_agent_id:delegation> Please review this code.
```

Replace the target with a channel member's agent ID or handle. The desktop renders a known target as `@handle`. The backend processes transfers only when the harness emits a completed `message`; streamed `text_delta` events never dispatch work. Inline transfers preserve the complete original message as task context. Multiple delegation targets are supported, with at most one handoff per message and one transfer per target. Duplicate targets or multiple handoffs reject the message before dispatch. Code examples, blockquotes, and escaped markers do not dispatch work.

The complete fenced JSON format remains supported:

````text
```lgt-transfer
{"mode":"handoff","target":"assistant","text":"Schedule the requested meeting tomorrow. Include the agreed participants."}
```
````

`mode: "delegation"` dispatches work while preserving ownership. Ordinary agent `@mentions` of other members also delegate. An agent's mention of itself stays in the message text and is omitted from the `mentions` payload. Explicit self-transfers fail the run. `mode: "handoff"` is available only to the current primary in `routing_mode: primary` when `allow_handoff` is true and its turn's ownership version is still current. The receiver's normalized `run_started` accepts the task for execution and atomically transfers ownership and activity attribution. A queued, cancelled, failed-before-start, or removed receiver does not acquire ownership. A newer selection, assignment, disabled policy, or unavailable source rejects the ownership transfer; already delivered work continues as delegation. Transfer controls are parsed only from completed agent outputs. The legacy fenced format must still occupy the complete message. Invalid transfers fail the run, and transfers respect membership and the hop limit. Custom harnesses may send structured transfer metadata; see their [protocol](custom-harness.md).

Committed transfer messages include `transfers`, an array of objects with `mode`, resolved `target`, task `text`, `source`, and `ownership_version`. A single transfer also exposes the legacy `transfer` object. The `mentions` array contains resolved recipient IDs. These fields are available in assigned-message context so each recipient can identify its task and transfer mode.

The append-only log records `ownership_changed` with `primary_agent_id`, `previous_agent_id`, `primary_handle`, `reason` (`user_selection` or `accepted_handoff`), and `ownership_version`. `agent_transfer` records `mode`, `status` (`requested`, `accepted`, or `rejected`), `source`, `targets`, `message_seq`, and optional explanatory `text`. Agent progress, completion, and delegation messages never change ownership.

Direct primary delivery writes `routing_decision` with `method: "primary"`, `reason_code: "primary"`, and `reason: "channel primary agent"`. Mention payloads retain their existing fields; historical model-router events remain readable. Run and queue persistence includes `task_owner_id`; run responses also expose the ownership version captured for the turn. These are task attribution fields; the channel summary remains authoritative for the current destination.

**Working directory.** A channel's cwd can change only while none of its runs is active. The change appends a `cwd_changed` event with `cwd`, `previous_cwd` and `managed`. Sessions are keyed to the old cwd, so they fail resume validation and rebuild cold from the log. The rebuilt prompt states the new directory. The old directory stays on disk. This replaces the original spec's rule that cwd is immutable.

**Members.** Adding a new agent appends `member_added`. Removing an agent appends `member_removed`, cancels the agent's `awaiting_agent` deliveries, and cancels its active runs in that channel. The membership change commits first, so a cancelled run cannot dispatch more work to the removed agent. Removing the primary leaves the channel unassigned until the user selects another member. A DM's agent cannot be removed; archive the DM instead. Both events render to agents as system lines.

**Queued deliveries.** On restart, legacy `awaiting_route` items are cancelled with a visible system notice asking the user to select a primary and resend. The original message remains in history. `cancel_delivery` marks pending queue items `cancelled` and appends `delivery_cancelled` with `target_seq`, `agent_ids` and `retracted`. If no agent has received the local human's message, and none will, the message is also retracted. Retraction appends a `message_edit` with `deleted: true`, which removes the message from every agent's future context.

**Fresh context.** The Fresh context action and standalone `/new` use the same reset in DMs and channels. The reset appends `context_reset` with an empty payload and cancels earlier pending deliveries in the same transaction, including delegations and handoffs. Each affected message gets a visible `delivery_cancelled` event with `target_seq`, `agent_ids`, `retracted: false` and `reason: "context_reset"`. Messages remain in scrollback. Cancelled handoffs leave channel ownership intact. Dispatched turns keep their captured prompts, and new turns rebuild cold from the reset. A backend reopening an older database also cancels any pending deliveries left behind an existing reset before dispatching new work.

**Steering.** A queued delivery is `steerable` when the message is the local human's own, is not a skill invocation, and its recipient has a `running` turn on a harness that takes input mid-run (Codex and Claude; the `/harnesses` catalog reports `capabilities.steer`). `POST /channels/{id}/messages/{seq}/steer` sends the message, rendered as a `<steering>` note plus the message line and its native images, into that turn: Codex through app-server `turn/steer` with the active turn's ID as `expectedTurnId`, Claude as another stream-json user message on the CLI's still-open stdin. While the steer is in flight, it retains its reservation through a reset. Harness acceptance marks the item `dispatched` and appends `delivery_steered` with `target_seq`, `agent_id`, `run_id`, and `edits_through_seq`, the channel sequence captured when rendering the prompt. Refusal returns `400 invalid_request`. A refused item goes to the next turn in the same context, or is cancelled if Fresh context intervened. A resumed session omits messages already steered into it. Edits after prompt capture force a cold rebuild even while harness acknowledgement is pending.

**Attachments.** Uploads are stored under `data_dir/attachments/<attachment_id>/` with a sanitized filename, size and SHA-256. They are never stored in the channel cwd. An upload that exceeds `attachment_max_bytes` returns `413 too_large` and leaves no file behind. An attachment belongs to one channel and binds to exactly one message. After it is sent, it can't be rebound or deleted, and database triggers enforce this. The message payload records `attachment_id`, `filename`, `media_type` and `size_bytes`. Context rendering lists each file with its current absolute path, so any agent can open it. Codex also passes images as `localImage` inputs. Claude passes images and PDFs as native content blocks through streaming stdin. Custom harnesses receive file paths and metadata in their turn request.

## Configuration

`config.example.json` contains the settings. The original numeric runtime settings remain required. New settings have defaults: `allowed_origins: []`, `attachment_channel_quota_bytes: 262144000`, `attachment_retention_seconds: 86400`, `thumbnail_max_dimension: 512`, `listen_host: "127.0.0.1"`, `listen_port: 8000`, `advertised_url: null`, `refresh_limits_on_start: true`, and `everything_max_rounds: 8` (automatic rounds [Everything](#everything) may take after one message from the person).

`allowed_origins` contains exact origins without paths, credentials, queries, or fragments. It can include `tauri://localhost`, a development HTTP origin, or the literal `file://`. Wildcards and opaque `null` origins are rejected. Loopback client and Host checks apply only when remote listening is disabled. Remote mode accepts authenticated peers without subnet restrictions. Allowed HTTP origins receive CORS headers; preflight permits the API methods, `Content-Type`, and `Authorization`.

`listen_host` accepts `127.0.0.1` or `0.0.0.0`; `listen_port` is an integer from 0 through 65535. `advertised_url` is a reachable HTTP(S) origin without credentials, paths, query strings, or fragments, and cannot be a wildcard address or port zero.

`attachment_max_bytes` caps each upload; the channel quota counts sent and unsent files. Concurrent uploads share the same quota check. Unsent uploads expire after the retention window. Cleanup runs at startup and periodically. Sent files stay immutable. Thumbnails reject invalid images and excessive dimensions.

`data_dir` expands the home directory marker. A relative path resolves beside the configuration file. The directory holds `workspace.sqlite3`, `workspace.lock`, managed `workspaces`, uploaded `attachments`, and per-run `logs`.

`codex_bin` optionally selects a locally installed Codex executable. With null, `cli_discovery.resolve_codex_binary` checks PATH, then common user installation locations (`~/.local/bin`, `~/.cargo/bin`, Windows npm/Scoop and Unix Homebrew/Volta locations). Windows npm launchers resolve to the native executable in the installed package, without a shell. An invalid explicit override never falls back. Codex 0.151.0 or newer is required; model discovery also checks protocol compatibility through the pinned Python SDK. No Codex executable is bundled.

`POST /harnesses/scan` resolves the executable again. Catalog `path` and `version` describe that installation; optional `error` reports missing, incompatible or failed Codex discovery. Model lookup and agent validation surface this error. New runs, skill discovery and default Codex checkpoints use the scanned executable; existing runs are not restarted. `claude_command`, `gemini_command`, and `codex_checkpoint_command` remain explicit argv arrays. A non-null checkpoint command overrides discovery. Commands launch without shell interpolation.

Channels and DMs store their own `checkpoint_mode`. New channels and existing channels migrated from an older database start with the configured mode. PATCH selects `deferred` (skip new summaries) or `cli` (generate summaries after eligible completed runs). The selection appears on channel summaries and in the `channel_changed` event. A summary already in progress can finish.

The configured default `checkpoint_mode` must be `cli` or `deferred`. The CLI summarizer uses `checkpoint_claude_model`, `checkpoint_codex_model`, `checkpoint_timeout_seconds`, `checkpoint_attempts`, and the CLI commands.

The workspace chooses which CLI writes summaries, stored in the `workspace_settings` table and changed with `PATCH /workspace/settings`:

```json
{
  "checkpoint_summarizer": {"harness": "codex", "model": "gpt-6.2-sol",
                            "default_models": {"claude": "haiku", "codex": null}},
  "checkpoints": {"default_mode": "deferred", "threshold_chars": 100000, "tail_chars": 25000, "summary_chars": 10000}
}
```

Until it is changed, Claude runs first with `checkpoint_claude_model`. The selected `harness` gets `checkpoint_attempts` tries with `model`, or with its configured model when `model` is null (`default_models`; a null Codex model lets the Codex CLI choose). The other CLI then gets the same number of tries with its configured model. PATCH requires `claude` or `codex`, an installed CLI, and a model id from that harness's `/harnesses` catalog (400 otherwise); unknown fields are 422. A change applies to the next summary. A summary already running keeps its CLI. `checkpoints` reports the configured limits and default mode; they are read-only. `startup_timeout_seconds` bounds SDK initialization and thread or turn setup. It does not bound the duration of an active specialist turn.

For existing configuration files, the loader maps `router_model`, `codex_router_model`, `router_attempts`, and `codex_router_command` to their checkpoint equivalents. The old `router_timeout_seconds` supplies checkpoint and startup timeouts. Supplying both old and corresponding new names is rejected. `router_context_events` and `route_after_active` are accepted and ignored; they enable no router behavior.

The SDK dependency is pinned to `openai-codex==0.160.1`. The adapter uses the public SDK for JSON-RPC. Private SDK access includes the binary resolver, subprocess handle for process status and termination, and the wrapped async client for the typed `skills/list` request, which the high-level SDK does not expose. The byte host forwards protocol traffic unchanged, caps lines, and records stderr.

The adapter records token usage and available rate-limit windows. Codex reports them through `account/rateLimits/updated`; Claude through the `rate_limit_event` it prints each turn, mapped to `{primary: <5-hour window>, secondary: <weekly window>}` where each window is `{used_percent, window_duration_mins, resets_at}` (`resets_at` in epoch seconds). At startup, when `refresh_limits_on_start` is true, the backend reads current limits in the background so they show before any run: Codex through `account/rateLimits/read` (no model call), Claude through one minimal tool-free turn on `checkpoint_claude_model` (a few cents or less of usage). Afterwards they update with each run. Unsupported plan usage stays unavailable rather than becoming an estimated bill.

## Verification sources

The [official SDK getting-started guide](https://github.com/openai/codex/blob/main/sdk/python/docs/getting-started.md) documents installation, authentication reuse, async clients, and thread resume. The [SDK API reference](https://github.com/openai/codex/blob/main/sdk/python/docs/api-reference.md) documents streamed turn handles and interruption. The [app-server protocol documentation](https://learn.chatgpt.com/docs/app-server) describes JSON-RPC notifications and thread and turn methods.

Tests use controlled runners, recorded notification shapes, and a local app-server fixture through the actual official SDK. The suite does not make model calls. POSIX process group tests require a POSIX host.

The [Claude CLI reference](https://code.claude.com/docs/en/cli-reference) documents print mode, streaming, resume, and tool settings. The [Claude streaming input guide](https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode) documents native image content blocks. The [Gemini headless reference](https://geminicli.com/docs/cli/headless/) documents NDJSON events and terminal exit codes.

## Everything

Everything is one special channel in which the person texts an agent that hands work to connected channels. There is at most one per workspace. Its channel summary has `everything: true`. It can't be renamed, archived or moved, its members can't be changed through the channel routes, and it accepts no skills or commands except `/new`. Its runs have no tools but those for [connected apps](#connected-apps), and don't count toward `concurrent_runs`.

| Route | Behavior |
| --- | --- |
| `GET /everything` | The state below. `channel_id` and `agent_id` are null before setup. |
| `POST /everything` | Set up (201). Body `{"agent_id": "…", "channel_ids": [], "alias": "chief"}`. Connects the channels and requests their summaries. |
| `PATCH /everything` | Change any of `agent_id`, `alias`, `runtime` and `check_ups`. |
| `PUT, DELETE /everything/channels/{channel_id}` | Connect or disconnect an ordinary channel. |
| `POST /everything/channels/{channel_id}/summary` | Request a new summary (202). No model runs when nothing is new. |
| `PATCH /everything/schedules/{schedule_id}` | Pause or resume repeating work. Body `{"paused": true}`. |
| `DELETE /everything/schedules/{schedule_id}` | Delete it. 404 when it is already gone. |
| `POST /everything/messages/{seq}/proposals/{proposal_id}/approve` | Create what was proposed (201). |
| `POST /everything/messages/{seq}/proposals/{proposal_id}/decline` | Decline it (201). |
| `POST /everything/messages/{seq}/requests/{request_id}/approve` | Make a change in a connected app, or start held work, exactly as shown (201). A change goes on in the background; its outcome is an event. |
| `POST /everything/messages/{seq}/requests/{request_id}/decline` | Decline it (201). |

An alias has 1–32 letters, digits, `-` or `_`, and can't match an agent handle. While Everything exists, new agents can't use the alias or `everything` as a handle.

`runtime` is the CLI and model for Everything alone: `{"harness": "claude", "model": "haiku", "reasoning_effort": null}`, with `harness` one of `codex`, `claude` and `gemini`, checked like an agent's. Null, the default, uses the agent's own. It applies from the next turn.

`check_ups` is `{"enabled": true, "every_minutes": 30}` (the default), with 5 to 1440 minutes. That is the least time between two check-ups. Turning them off also drops the ones Everything scheduled.

The approve body holds the person's edits: `name`, `cwd`, `agent_ids`, `new_agents` (`handle`, `name`, `description`, `harness`, `model`, `system_prompt`) and `primary` (a handle). An omitted field keeps the suggestion, and an empty `cwd` uses a managed folder. The whole body is checked before anything is created.

State, also sent as the `everything` WebSocket frame in the snapshot and after each change:

```json
{"channel_id":"…","alias":"chief","agent_id":"…","runtime":null,
 "check_ups":{"enabled":true,"every_minutes":30,"last_at":"…","running":false},
 "activity":{"phase":"reading","channel_name":"#backend"},
 "channels":[{"channel_id":"…","purpose":null,"summary":"…","summary_status":"ready","summary_error":null,"summary_updated_at":"…"}],
 "tasks":[{"task_id":"…","channel_id":"…","status":"running","agents":[{"agent_id":"…","run_id":"…","status":"running","activity":"Reading login.ts"}]}],
 "schedules":[{"schedule_id":"…","title":"Morning check","prompt":"…","days":["mon","tue","wed","thu","fri"],"time":"09:00","paused":false,"last_at":null,"next_at":"…"}]}
```

`schedules` is the work Everything repeats. `days` and `time` follow the clock and time zone of the computer that runs the backend. `next_at` is null while paused, and in the past for the moment until due work starts.

`summary_status` is `pending`, `running`, `ready` or `failed`. `tasks` lists open tasks only. A task agent's `activity` is null when there is nothing more specific than the status.

`check_ups.last_at` is the latest check-up, or null. `running` is true while Everything looks at its work unasked. That turn may end without a message, so `activity` stays null.

The top-level `activity` is what Everything is doing on its current reply, or null when it isn't replying or its agent is still starting. `phase` is `thinking` (the person's message), `looking` (in a connected app, named in `channel_name`, or null for all of them), `reading` (an update or a thread; `channel_name` when it came from one conversation), `retrying` (a rejected action), `writing`, or, while it writes an action, `delegating`, `summarizing`, `asking`, `proposing` or `scheduling`. The reply's text isn't sent before it is complete.

### Messages and events

- An agent message in Everything can carry `payload.everything` with `tasks` (`task_id`, `channel_id`, `channel_name`, `title`; started or continued), `proposals`, `question` (`question`, `options`) `schedules` (what it saved: `change`, which is `added`, `changed`, `paused`, `resumed` or `removed`, `schedule_id`, `title`, `days`, `time`) and `failed` (why a requested action was rejected after one retry). From connected apps come `apps` (what it looked up: `app`, `app_name`, `action`, `arguments`), `changes` (the same plus `request_id`, `tool` and `deletes`; made only when approved), `held` (`request_id`, `type`, `title`, `prompt`, `channel`, `channel_name`, `agent`; started only when approved) and `from_apps`, true when the message follows from what an app returned.
- `everything_response` also answers a change or held work, with its `request_id` in `proposal_id`. An approved change gets a second one whose `decision` is `done`, `failed` or `unknown`, with `error`.
- A proposal has `proposal_id`, `kind` (`channel` or `agent`), `name`, `reason`, `agent_ids`, `new_agents`, and where they apply `purpose`, `primary`, `cwd`, `first_task` (`title`, `prompt`), `channel_id` and `channel_name`.
- Answer a question with `POST /channels/{channel_id}/messages` and `answers_seq`, the question's seq. Each question takes one answer.
- `everything_task`: a task after each status change: `task_id`, `source_seq`, `channel_id`, `channel_name`, `agent_id`, `title`, `status` (`pending`, `running`, `finished`, `failed`, `cancelled`), `error` and `message_seq`, the briefing's seq in its channel.
- `everything_response`: a decision: `target_seq`, `proposal_id`, `decision` (`approved` or `declined`), `text`, and the created `channel_id` and `agent_ids`.
- `everything_inbox`: something the agent was told: `type` (`report`, `mention`, `task_finished`, `task_failed`, `task_interrupted`, `answer_interrupted`, `summary`, `read`, `check_up`, `scheduled`, `action_error`), `text`, and where it came from. A `note` records a turn that ended without a message. `read` and `check_up` name what was looked at (`reads`, `looks`), never its text. `scheduled` is repeating work that is due, with its `schedule_id`, `title` and `due_at`. A `mention` is the person's own message from another conversation.
- In the target channel the briefing is a `message` with `author_kind: "everything"`, `author_handle` set to the alias, and `payload.everything_task` (`task_id`, `title`, and `focus_mode` when Everything chose it for this thread).

### Actions

A reply ends with one `lgt-everything` JSON block. Its text is removed from the message.

| Action | Fields |
| --- | --- |
| `delegate` | `channel`, `title`, `prompt`; optional `agent`, `focus` (focus mode for this thread; the channel's by default) and `check_after` (minutes until a look) |
| `follow_up` | `task`, `prompt`; optional `focus` and `check_after` |
| `read` | `task`, or `channel` with an optional `thread` (any message seq in it); optional `before` (a seq). At most 3 per message |
| `check_later` | `minutes` (at most 7 days), `note`; optional `task` |
| `schedule` | `title`, `prompt`, `time` (24-hour, local) and optional `days` (`mon` to `sun`; every day by default). With `schedule`, an id, it changes only the fields given, which may include `paused`. Only in a turn that answers the person, and not one that follows from a connected app. At most 20 |
| `unschedule` | `schedule`; the same conditions |
| `quiet` | Ends the turn without a message. Refused when the person, or a result, needs an answer |
| `summarize` | `channels` |
| `ask` | `question`, `options` |
| `propose_channel`, `propose_agent` | See the proposal fields above |

### Seen

The `queued` run-status event of every run, in any channel, lists the event seqs it picked up in `delivery_seqs`. In Everything, a message is delivered while it is queued or its run is starting, and seen once that run reports `running` (or `completed`). A run that fails before then never saw it.

### Busy agents

Work from Everything never waits behind other work in its channel. If the agent has a run there, the briefing is steered into it: a `delivery_steered` event with `author_kind: "everything"` and `author_handle`. If the harness can't be steered, or keeps refusing for 5 seconds, that run is cancelled, whoever started it, and a new one starts. The channel gets a `system` event with `code: "run_replaced"` and the stopped `run_id`; a task stopped this way is `cancelled`, with the reason in `error`. Messages the person queued for that agent join the new run. A `report` covering several tasks lists them in `task_ids`.

### Alias

The person can write `@<alias>` in any channel or DM. That message reaches Everything, which replies in its own channel. Its `routing_decision` has `method` and `reason_code` set to `everything` and an empty `agents` list, unless another agent is mentioned too. Agents reach Everything only from connected channels or while working on a task it gave them.

## Connected apps

`GET /connections`, the other `/connections` routes and the `connections` WebSocket frame share one shape:

```json
{"configured": true, "key_storage": "keychain", "error": null,
 "services": [{"id": "gmail", "name": "Gmail", "description": "Mail in your Google account", "status": "connected", "access": "read"}]}
```

`key_storage` is `keychain`, `file`, or null without a key. `status` is `disconnected`, `waiting`, `connected` or `expired`. Services are `gmail`, `googledrive`, `outlook` and `one_drive`. The key is never returned. A refused key or a Composio failure is a `400` whose message can be shown as it is.

Everything follows `access` too, but each change waits for the person's approval.

`/connections/mcp` is for running agents only. It takes a per-run bearer token over loopback, refuses requests with an `Origin`, and answers `403` otherwise, `502 composio_unavailable` when Composio can't be reached, and `413` above 10 MiB. See `kb/topics/backend/connections.md`.

## Channel artefacts

The filesystem is authoritative: `<cwd>/.lgt/artefacts/<channel_id>/`. The backend
creates this directory before every agent turn and injects instructions and its
absolute path into the turn prompt (including resumed sessions). Supported files
are Markdown (`.md`, `.markdown`), HTML (`.html`, `.htm`) and PDF (`.pdf`), including
nested folders. Symlinks and paths outside the channel directory are rejected.
Changing cwd selects only the new folder; nothing is migrated. Listing never
recreates a missing folder. File preview is bounded to 32 MiB.

After finishing each creation or update, the agent emits a complete message:

````text
```lgt-artefact
{"name":"plan.md","path":"plan.md"}
```
````

`path` is relative to the artefact folder, or absolute inside it. `name` must match
the filename. The block may be the whole message, or end it after the agent's reply (`artefacts.split_announcement`). It must start a line, and nothing may follow it. The backend removes it from the saved text, which keeps the prose; a message that is only the block becomes "Created or updated artefact: <name>". A block quoted mid-message, in a blockquote, or inside another code fence never activates. Streaming deltas do not activate
the viewer. Validation failure becomes a readable message without moving files
or failing the whole run. A valid message persists `payload.artefact` (metadata
plus `cwd`) and emits a live-only `artefact_open` frame with `channel_id` and
`artefact`. Replaying history does not reopen files.

| Route | Behavior |
| --- | --- |
| `GET /channels/{id}/artefacts` | Current recursive list: `name`, relative `path`, `kind`, `size_bytes`, `revision`, `modified_at` (UTC ISO). Sorted newest first |
| `GET /channels/{id}/artefacts/content?path=…` | Authenticated bytes with a CORS-exposed `X-Artefact-Revision` header. HTML is served as non-executable plain text. |
| `PATCH /channels/{id}/artefacts?path=…` | Body `{ "name": "new.md" }`; rename within the same folder, preserving extension; never overwrite |
| `DELETE /channels/{id}/artefacts?path=…` | Delete that file |
| `POST /channels/{id}/artefacts/preview?path=…` | Authenticated HTML preview creation. Returns `{ "url": "…", "revision": "…" }` for the exact version the ticket can serve. |
| `GET /artefact-preview/{ticket}` | Single-use HTML capability, expires after 60 seconds; no workspace credentials required |
| `POST /channels/{id}/artefacts/attach` | Body `{ "path": "reports/plan.md", "revision": "…" }`. Copies the displayed version into an ordinary unsent attachment (201). |

Capture takes the opaque revision from the content header or the HTML ticket response.
If the source changed or went missing, the API returns `409 artefact_changed` and asks the user to refresh.
The response is ordinary attachment metadata with `message_seq: null` and `source: {path, revision}` for the draft display.
The snapshot follows the normal attachment size, channel quota, discard and retention rules.
Send its ID explicitly through the usual message route. Subsequent filesystem edits, renames and deletions leave the copied bytes intact.

Rename/delete run through the channel mailbox and publish durable
`artefact_changed` events (`path`, `new_path` or null, `cwd`). No catalogue is stored.
HTML previews use an opaque-origin sandbox with scripts but no same-origin,
forms, popups, nested frames, connect/fetch, or native bridge access. HTTPS scripts,
styles, fonts and images are permitted. Preview tokens grant one file view only,
are bounded to 128 pending tickets, and are invalid after cwd changes. Credentials
are never placed in the preview or URL; responses are no-store/no-referrer.

The desktop Artefacts tab refreshes filesystem listings every three seconds while
visible. Live open frames reopen both new and updated files in the active channel;
other channels notify without navigation. Historical message replay does not
open files. Desktop uses a 50/50 chat/viewer split, phones use a full-width viewer.
PDF.js is loaded lazily with its worker and decoding assets bundled for offline use.
