---
id: 20261008-harness-adapters
title: Harness adapters
tags: [backend, harness]
created: 2026-10-08
updated: 2027-01-01
related: [20261008-run-lifecycle, 20261008-process-hosting, 20261008-full-permission-agents, 20261008-open-gaps, 20261013-skill-invocation, 20261025-focus-mode, 20261208-message-steering, 20261224-everything, 20261225-connections]
summary: The harness registry (discovery, catalogs, capability-based validation, runner factory) and the Codex, Claude, Gemini, and custom adapters that turn CLI output into normalized events.
---

# Harness adapters

> Summary: The harness registry (discovery, catalogs, capability-based validation, runner factory) and the Codex, Claude, Gemini, and custom adapters that turn CLI output into normalized events.

## Codex session resume

`CodexAppServerRunner.start` calls `thread_resume(..., include_turns=False)`. The SDK sends `excludeTurns: true`, so a large native history is not returned through the bounded host. This omits response history only; Codex retains its model context. Lgt renders history from its own event log. The pinned SDK supports this option; locally installed Codex must be at least 0.151.0.

## Local Codex discovery

`lgt/cli_discovery.py` resolves an explicit `codex_bin`, PATH, then common installation locations. Windows npm shims resolve to their native executable without a shell. Missing explicit paths fail instead of falling back. Lgt ships the Python SDK only: `pyproject.toml` overrides the pinned dependency metadata to omit its executable package, and the release builder installs the exported lockfile with `--no-deps`.

Rescanning refreshes the executable used by model discovery, new runs, skills and default checkpoints. The catalog reports the actual path/version and an optional `error`; missing Codex does not prevent backend startup. Existing runs keep their original process.

## Registry (`lgt/harnesses.py`)

`HarnessRegistry` holds one catalog entry per harness: `harness`, `found`, `path`, `version`, `auth`, `capabilities`, `models` and `tools`. `GET /harnesses` serves this catalog.

- **`scan()`** (`POST /harnesses/scan`) runs the following checks:
  - `--version` on each CLI;
  - `claude auth status` for Claude's sign-in state;
  - for Codex, `client.models()` and `client.account()` through the SDK;
  - `--help` checks that confirm the Claude and Gemini capability flags.
  - Gemini auth stays `unknown`, because it has no read-only check.
- **`probe_custom(command, extra_args)`** runs `<argv> --lgt-probe` and validates the descriptor in [docs/custom-harness.md](../../../docs/custom-harness.md). The result is cached per argv. The cache is in memory, so `BackendRuntime.start` probes every stored agent once at launch (concurrently, logging failures). Without that, `capabilities_for` raised `harness custom is not probed` after every restart.
- **`validate_agent(agent)`** is called from `Orchestrator.put_agent`. It rejects:
  - an unknown or uninstalled harness;
  - a model not in the catalog;
  - `allowed_tools` when the harness can't enforce them, or tools outside its catalog;
  - unsafe `extra_args`. Claude allows only `--max-turns N` and `--max-budget-usd X`; custom harnesses reject `--lgt-*` flags.
- **`runner(harness)`** is the orchestrator's runner factory. **`artifact_exists`** checks that a stored session can still be resumed.

## Model-specific reasoning

`GET /agents/{id}/models` returns the agent's provider catalog, including its custom command probe when applicable. Model entries add ordered `reasoning_modes` and `default_reasoning_effort`. Codex reads these from the SDK, Claude gates them on installed CLI and model support, and Gemini currently exposes no configurable modes. Custom probes can advertise and honor their own modes.

`PATCH /agents/{id}/inference` accepts only model and reasoning effort, validates them through `HarnessRegistry`, preserves provider and unrelated config, and broadcasts the saved agent. SQLite stores the nullable effort. Codex sends it through the turn SDK, Claude passes `--effort`, and custom turn JSON includes `reasoning_effort`. Null uses provider defaults.

## Adapters

`HarnessRegistry.skill_adapters` discovers skills per harness and isolates discovery failures. Codex uses typed native `skills/list`; Claude discovers scoped files and enabled plugins. The channel catalog computes eligibility independently of the primary. Native invocation respects the agent tool policy, including explicit `Skill` access for allowlisted Claude agents. See [Skill discovery and invocation](skill-invocation.md).

| Harness | File | How it runs |
| --- | --- | --- |
| `codex` | `lgt/codex_adapter.py` (`CodexAppServerRunner`) | Official `openai-codex` SDK (pinned `0.160.1`) driving `codex app-server` through `sdk_host.py`. Starts or resumes a thread and streams turn notifications. Images go in as `LocalImageInput`. Reports token usage and `account/rateLimits/updated` limits. Images coming back in tool results become attachments; see below. |
| `claude` | `lgt/streaming_adapter.py` (`ClaudeRunner`) | `claude -p --output-format stream-json --verbose --include-partial-messages --input-format stream-json --model … --append-system-prompt …`. The prompt, images and PDFs go to stdin as stream-json content blocks. `--resume <session>` when resuming. |
| `gemini` | `streaming_adapter.py` (`GeminiRunner`) | Gemini headless NDJSON with `--approval-mode yolo`. The system prompt and the turn go to stdin, never into an argument, because Windows caps a command line at 32,767 characters and Linux one argument at 128 KiB. No tool allowlist and no image input. |
| `custom` | `streaming_adapter.py` (`CustomRunner`) | The agent's `command` argv. Receives one JSON turn request on stdin and emits protocol v1 events. Always runs cold. |

`StreamingRunner` handles everything shared by the NDJSON adapters:
- spawning through `processes.spawn_command` in the channel cwd;
- bounded stdout lines (`ndjson_line_limit`). An oversized line goes to the runner's `oversized` hook, which fails the run by default. `ClaudeRunner` overrides it for tool results: Claude prints each tool result as one `user` line with images inline as base64, so reading a large screenshot used to kill the run with `NDJSON line exceeds … bytes`. Now the result becomes `[Output omitted: …]` with `truncated: true` and the run continues. Any other oversized Claude line still fails;
- the stderr log file;
- terminating the process tree on cancel;
- the rule that a run fails without a terminal event or with a nonzero exit;
- with `keeps_stdin_open` (Claude only), stdin stays open until the first terminal event so `steer` can write more input, and output after a terminal event is a follow-up turn announced by `turn_completed`. See [Message steering](message-steering.md).

**Steering.** `CodexAppServerRunner.steer` and `ClaudeRunner.steer` add input to a running turn and return whether the harness accepted it: Codex through `turn/steer` on the active turn handle, Claude as another stream-json user line. Gemini and custom runners define no `steer`. The catalog reports `capabilities.steer` (Claude: when `--input-format` is in its help); custom probes always get `false`, because protocol v1 has no steering input.

**Images in tool results.** Every adapter's `tool_result()` lifts base64 images out into attachments ([attachments](attachments.md#tool-images)). For Codex, an MCP screenshot or a generated image (`imageGeneration`, whose `result` is bare base64) can make one app-server line longer than `ndjson_line_limit`. `sdk_host.py` used to stop forwarding at the limit, so the SDK read half a line and failed with `Invalid JSON-RPC line: '…'`, quoting megabytes of base64 into the failure card. Now the host spools such a line to disk, up to `--spool-limit` (`ndjson_line_limit + 2 × attachment_max_bytes`). It writes the images to `--spool-dir` (`log_dir/<run_id>.images`) and forwards the line with `lgt-spool:<file>` markers in each block's `data` field, which survives the SDK's typed parsing. `tool_result(image_dir=…)` reads the files and deletes them, and the runner removes the directory when the turn ends. Without `--spool-dir`, the host refuses every oversized line as before. Claude's oversized results are still omitted, not spooled.

## Normalized events

Each adapter yields `NormalizedEvent(kind, data)` with these kinds:

- `process_started`, `run_started`
- `text_delta`, `message`
- `tool_call`: `tool_call_id`, `tool`, `label`, `summary`, `input`
- `tool_result`: `tool_call_id`, `is_error`, `exit_code`, `duration_ms`, `bytes`, `lines`, `truncated`, `output`
- `usage`: increments, or `cumulative` totals, of `tokens_in`, `tokens_out`, `tokens_cached_in`, `tokens_cache_creation`, `tokens_reasoning` and `tokens_total`, plus `context_tokens` and `model_context_window`
- `limits`
- `turn_completed`: a steered run answered and continues to handle the steering input; Claude adds the answer as `final_message`
- `run_finished`

`bytes` and `lines` describe the full output before truncation to `tool_output_cap`.

## Final replies

[Focus mode](focus-mode.md) uses Codex `message.phase`, Claude terminal `result` text, and Gemini text after the last tool activity. Claude/Gemini attach authoritative text as `run_finished.final_message`; streaming runners wait for process exit before publishing that terminal event. Custom messages may carry `phase: commentary | final_answer`; without it, the last completed message after tool activity is the fallback. Approval-bypass flags remain in force in both modes.

## Claude plan limits

With stream-json output the Claude CLI prints a `rate_limit_event` on each turn. Its `rate_limit_info.unifiedWindows` holds `five_hour` and `seven_day` entries with `utilization` (a 0-1 fraction) and `resetsAt` (epoch seconds). `ClaudeRunner.translate` (`_claude_limits`) maps them to the Codex snapshot shape: `primary` is the 5-hour window and `secondary` the weekly one, each `{used_percent, window_duration_mins, resets_at}`, with `used_percent` rounded to a whole percent. Events with no numeric `utilization` yield no snapshot. The catalog reports `rate_limits: true` for Claude. Limits also refresh at startup: `BackendRuntime.start` creates a background task for `Orchestrator.refresh_limits`, which calls `HarnessRegistry.fetch_limits` (setting `refresh_limits_on_start`). Codex is read with `account/rateLimits/read`, which costs nothing. Claude has no such call, so `_claude_limits` runs one tool-free `claude -p` turn (`--tools ""`, `--no-session-persistence`, `--max-turns 1`, the checkpoint model) and parses its `rate_limit_event`; that costs a little usage per launch. Signed-out, missing or failed harnesses are skipped with a warning. Between launches the stored snapshot is replayed and each run refreshes it.

## Known adapter gaps

- Claude tool results have `duration_ms: null`.
- Tool `summary` strings use absolute paths.

Both are tracked as D3 and D4 in [open gaps](../status/open-gaps.md).

## Connected apps

`Turn.connections` carries a run's address and token for the [apps the person connected](connections.md). `StreamingRunner.connection_settings` returns a CLI's MCP settings, which go into a per-run file; Codex takes them in its thread config. The token is only in the environment.

## Chat-only turns

`Turn.chat_only` (Everything) takes away the CLI's own tools and the person's own MCP servers. With `Turn.connections` it adds the two tools for [connected apps](connections.md#everything-in-the-apps).

| CLI | How |
| --- | --- |
| Claude | `--tools ""` and `dontAsk`, with `mcp__*` disallowed; or, with connections, `--strict-mcp-config` and only `mcp__connections` allowed |
| Codex | `chat_config()`: every feature with tools off, `web_search` disabled, and each server in `config.toml` disabled by name, because an empty `mcp_servers` doesn't replace them. What stays is `apply_patch`, which the read-only sandbox stops, and helpers without effects |
| Gemini | `tools.core` in `.gemini/settings.json` of Everything's own folder, which `GEMINI_CLI_TRUST_WORKSPACE` makes Gemini read. The default approval mode alone keeps `read_file` and web search |
| Custom | Only told in the prompt, and gets no connections |

Checked on 2026-12-27 by reading the tools each real CLI offered a stand-in model. Until then Everything on Codex could run read-only commands, and on Codex and Gemini it could read files and search the web.

## Related

- [Run lifecycle](run-lifecycle.md) — how normalized events are consumed.
- [Process hosting](process-hosting.md) — spawning and killing process trees.
- [Full-permission agents](../decisions/full-permission-agents.md) — why runs bypass approvals.
- [Open gaps](../status/open-gaps.md) — remaining adapter work.
- [Everything](everything.md) — the cross-channel conversation.
