---
id: 20261008-open-gaps
title: Open gaps
tags: [status, backend, desktop]
created: 2026-10-08
updated: 2027-01-02
related: [20261008-no-frontend-workarounds, 20261008-screens, 20261008-harness-adapters, 20261008-websocket-protocol, 20261008-changelog, 20261010-desktop-daemon]
summary: Summary of the open backend contracts (D3–D6) that block desktop features, what the UI shows meanwhile, and where the full contracts live.
---

# Open gaps

> Summary: Summary of the open backend contracts (D3–D6) that block desktop features, what the UI shows meanwhile, and where the full contracts live.

The full contracts are in `design/backend-gaps.md`, under "Open: found while building the desktop app". That file is the source of truth, and this note is a summary. When you close a gap, update both places and the [changelog](changelog.md).

| Id | Gap | Blocks | UI meanwhile |
| --- | --- | --- | --- |
| D3 | Claude `tool_result.duration_ms` is null | Per-tool and group durations | Durations omitted |
| D4 | Tool summaries use absolute paths | Design's relative paths in tool rows and activity lines | Shows the server's summary |
| D5 | `cancelled_by` on cancelled runs | "run cancelled by you" | "run cancelled after Ns" |
| D6 | Cancelling a single tool call | The × on live tool rows | Button omitted |

D2 is implemented: fresh sockets start at the acknowledged head; reconnects replay missed events and history is paginated over HTTP.

D1 is implemented: authenticated daemon discovery, detached launch, shutdown, and the frosted startup overlay. The [tray icon and "needs you" notifications](../desktop/tray-and-notifications.md) are built on it. Start at login and automatic restart after updates remain follow-up work.

Scheduled posts are covered by [repeating work in Everything](../backend/everything.md#repeating-work). Still open from the original list is one product decision: event-triggered agent posts, such as the #infra-alerts example in the design.

## Related

- [No frontend workarounds](../decisions/no-frontend-workarounds.md) — why these are skipped, not faked.
- [Screens](../desktop/screens.md) — the affected elements.
- [Harness adapters](../backend/harness-adapters.md) — D3 and D4 live here.
- [WebSocket protocol](../backend/websocket-protocol.md) — D2.

- [Desktop daemon](../backend/desktop-daemon.md) - discovery, launch tokens, and shutdown.
