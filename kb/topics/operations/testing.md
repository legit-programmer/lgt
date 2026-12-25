---
id: 20261008-testing
title: Testing
tags: [ops, testing]
created: 2026-10-08
updated: 2026-12-25
related: [20261012-mobile-client, 20261008-repo-map, 20261008-running-locally, 20261008-known-issues, 20261220-releases, 20261224-everything]
summary: How to run the backend and desktop test suites, which test file covers which module, the fakes they use, and how UI changes were verified visually.
---

# Testing

> Summary: How to run the backend and desktop test suites, which test file covers which module, the fakes they use, and how UI changes were verified visually.

## Commands

```powershell
uv run pytest -q                      # backend: about 150 tests, no model calls
cd desktop; pnpm test; pnpm typecheck # desktop: vitest unit tests + tsc
```

## Backend suite (`tests/`)

| File | Covers |
| --- | --- |
| `test_store.py`, `test_store_contracts.py` | Schema, triggers, migrations, summaries, search, usage |
| `test_orchestrator.py`, `test_orchestrator_contracts.py` | Queueing, coalescing, routing, hops, sessions, statuses, retirement, bootstrap |
| `test_channel_changes.py` | cwd changes, member removal, delivery cancellation, attachments (orchestrator level) |
| `test_channel_routes.py`, `test_gateway.py` | HTTP and WebSocket routes, origin policy, replay and resync |
| `test_context.py`, `test_checkpoints.py`, `test_summarizer.py` | Rendering, resume or cold, checkpoints |
| `test_codex_adapter.py`, `test_harnesses.py` | Adapters, discovery, validation |
| `test_processes.py`, `test_oneshot.py`, `test_locking.py` | Process trees, one-shot CLI, lock |
| `test_runtime.py`, `test_server.py`, `test_services.py` | Config loading, the real app boot, catalogs |
| `test_daemon.py` | Private descriptor ownership, HTTP and WebSocket authentication, dynamic-port readiness, duplicate launch, and shutdown |

## Fakes

The fakes and helpers come from `tests/support.py` and the `tests/fake_*.py` files:
- `ControlledFactory` / `ControlledRunner` script runner output step by step;
- `fake_codex_app_server.py` and `fake_codex_sdk_server.py` stand in for Codex through the real SDK;
- `fake_streaming_cli.py` stands in for the Claude, Gemini and custom NDJSON CLIs.

Use `settings(tmp_path, **overrides)` to build a valid `Settings` object.

## Desktop suite (`desktop/src/**/*.test.ts`)

- `lib/timeline.test.ts`: block building rules.
- `store/workspace.test.ts`: frame reducer, partials, runs, snapshots.
- `lib/format.test.ts`: formatting and argv splitting.
- `api/client.test.ts`: shared launch attempts, retry, token refresh, authenticated HTTP and media, browser compatibility, and mobile boot without daemon discovery.
- `App.test.tsx`: loading through daemon and workspace startup, StrictMode deduplication, string errors, Retry, and the mobile pairing screen.
- `lib/gestures.test.ts`: swipe recognition, which panel a swipe opens or closes, and ignored targets.
- `lib/media.test.ts`: safe and de-duplicated filenames for mobile attachment saving.
- `components/PathPrompt.test.tsx`: the host-path dialog that replaces `window.prompt`.

Rust daemon tests live in `desktop/src-tauri/src/daemon.rs`. Run them with `cargo test --lib` from `desktop/src-tauri` when changing discovery or process launch.

## Visual verification

The UI was checked against a live backend with headless Edge:
- `msedge --headless=new --screenshot` for static views, using hash routes such as `#/c/<id>` and `#/agents/new`;
- a small Chrome DevTools Protocol script for clicking, typing and attaching files.

These scripts are not in the repo. Recreate them in a scratch folder if needed. Use a scratch `data_dir`, because real runs call models.

The phone layout was checked with headless Chromium (Playwright) at 390 x 844: the drawer, panel sheet, compact headers and CDP-driven swipe gestures against a live backend, and the pairing screen, connection dialog and scanner overlay in a `TAURI_ENV_PLATFORM=android` Vite build.

On 2026-12-20 every screen was audited again at 390 x 844 and 360 x 780 with Playwright (`isMobile`, `hasTouch`) against a scratch backend: the conversation, drawer, detail tabs, menus, composer suggestions, palette, DM, agent form, onboarding, Saved, Finished work, every Settings section and the dialogs. Each scenario also checked `innerWidth` for layout-viewport growth, elements past the right edge, and fields under 16px. Agents were custom harnesses running a local fixture script that prints canned replies, so no model was called.

The startup overlay was also checked in headless Edge at 1440 x 900 (dark) and 1024 x 640 (light), with backend requests held pending. Reduced-motion emulation produced no active overlay animations.

## Everything

`tests/test_everything.py` covers the backend, `tests/test_everything_work.py` reading threads, check-ups (with a clock it moves by hand), focus per thread and the CLI and model choice, `lib/everything.test.ts` the conversation model, `features/everything/Everything.test.tsx` the cards, chips, setup, panel and sidebar row, and `features/settings/EverythingSettings.test.tsx` its settings section.

On 2026-12-24 the flow was checked in headless Edge at 1440 x 900, 1000 x 760 and 390 x 844 (touch), with custom harnesses replying from a script. Two Haiku turns confirmed that a real model follows the action format.

## Related

- [Repo map](../overview/repo-map.md) — the modules under test.
- [Running locally](running-locally.md) — starting a backend for manual checks.
- [Known issues](../status/known-issues.md) — flaky or environment-dependent tests.
- [Mobile client](../desktop/mobile-client.md) — what the mobile tests and phone-width checks cover.
- [Releases](releases.md) — the release workflow runs these suites before building.
- [Everything](../backend/everything.md) — the cross-channel conversation.
