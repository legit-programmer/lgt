---
id: 20261008-known-issues
title: Known issues and caveats
tags: [status, ops]
created: 2026-10-08
updated: 2026-12-24
related: [20261008-process-hosting, 20261008-testing, 20261008-open-gaps, 20261008-harness-adapters, 20261008-cancel-retracts-message, 20261008-full-permission-agents]
summary: Behaviors and risks that are not bugs in the gap list but will surprise a newcomer — stopped requests staying in context, SDK private access, packaging, bundle size, test and line-ending quirks.
---

# Known issues and caveats

> Summary: Behaviors and risks that are not bugs in the gap list but will surprise a newcomer — stopped requests staying in context, SDK private access, packaging, bundle size, test and line-ending quirks.

## Behavior

- **Stopping a run does not retract the request.** The human message stays in the log, so the agent's next turn sees it and may answer it. Only cancelling a *queued delivery* retracts a message; see [cancel retracts message](../decisions/cancel-retracts-message.md).
- **The default avatar style is DiceBear Critters.** It changed from `bottts` on 2026-10-09. The store's one-time migration (`PRAGMA user_version` 1) switches existing default `bottts` avatars on the first open of an older database. A running backend picks this up only after a restart.
- **Gemini auth is always `unknown`.** There is no read-only check for it.

## Risks

- **Codex SDK private access.** `codex_adapter.py` reads the SDK's private subprocess handle (`_client._client._sync._proc`) and its binary resolver, both pinned to `openai-codex==0.160.1`. Re-test these before upgrading the SDK.
- **Packaging.** `processes.py` and `sdk_host.py` relaunch `sys.executable` with a script, so freezing the backend with PyInstaller or Nuitka breaks child processes. The desktop release build therefore bundles a real standalone interpreter with dependencies and backend source.
- **Manual loopback mode remains unauthenticated.** Remote listeners automatically enable daemon mode; the local desktop uses the launch token and paired clients use persistent device credentials. The owner-private discovery file protects it from other OS users; processes running as the same user remain trusted. See [full-permission agents](../decisions/full-permission-agents.md).

## Tooling quirks

- **Restricted development hosts.** Windows daemon launch requests job breakaway. A host that denies it still controls descendant lifetime, so closing that host can terminate the daemon. Normal installed-app launch avoids this development-host restriction.

- **Bundle size.** The main chunk is still over Vite's 500 kB warning, because of React, markdown and the DiceBear core. Avatar styles are separate lazy chunks, for example `critters` at about 53 kB.
- **`tests/test_server.py` boots a real server.** It starts one on a random port, and one environment once hit a local `ConnectTimeout`. Rerun the test before treating that as a regression.
- **Line endings.** Git on Windows warns "LF will be replaced by CRLF". The files are authored with LF.

## Artefact reads can fail intermittently on Windows

`tests/test_artefacts.py` sometimes fails with `KeyError: 'x-artefact-revision'`: reading a file right after writing it returned an error instead of the content. It also happens without other changes. Rerunning usually passes. The cause isn't confirmed; the stamp comparison in `artefacts.read` is the first place to look.

## Related

- [Process hosting](../backend/process-hosting.md) — the packaging caveat in context.
- [Testing](../operations/testing.md) — how to run suites.
- [Open gaps](open-gaps.md) — tracked contract gaps.
- [Harness adapters](../backend/harness-adapters.md) — SDK usage.
