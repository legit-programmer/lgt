# Backend

The Python package in `lgt/`: storage, orchestration, harness adapters, and the HTTP and WebSocket gateway.

- [Everything](everything.md) — the cross-channel conversation, delegated tasks, reading threads, check-ups, summaries and the `@chief` alias.
- [Connected apps](connections.md) — Gmail, Drive, Outlook and OneDrive for every agent through the person's own Composio key.
- [Runtime and configuration](runtime-and-config.md) — startup sequence, settings, data directory.
- [Event store](event-store.md) — schema, append-only log, event kinds, triggers, migrations, search.
- [Dispatch and queue](dispatch-and-queue.md) — mailboxes, queue states, coalescing, dispatch.
- [Message steering](message-steering.md) — steering a queued message into the recipient's running turn.
- [Run lifecycle](run-lifecycle.md) — statuses, final-reply seqs, output handling, cancellation, errors, orphan recovery.
- [Context and sessions](context-and-sessions.md) — prompt rendering, resume or cold, checkpoints.
- [Focus mode](focus-mode.md) — per-channel/DM streaming, final replies, retained tool summaries and native session reuse.
- [Message replies](message-replies.md) — text-only quotes, selected text, author routing and composer drafts.
- [Routing](routing.md) — required primary selection, shared ownership, inline handoff/delegation, completion-only dispatch, and explicit result pings to requesting agents.
- [Harness adapters](harness-adapters.md) — registry, model reasoning modes, Codex, Claude, Gemini, custom.
- [Skill discovery and invocation](skill-invocation.md) — sources, executor selection, native loading and permission gates.
- [Process hosting](process-hosting.md) — process trees, Job Objects, SDK host, one-shot calls.
- [Attachments](attachments.md) — storage, limits, binding, serving, native inputs.
- [Gateway HTTP API](gateway-http.md) — origin policy, errors, route map.
- [Device pairing and remote access](device-pairing.md) — named credentials, QR payloads, listener configuration, and local revocation.
- [WebSocket protocol](websocket-protocol.md) — start-from-now handshake, reconnect replay, frames, overflow.
- [Live state frames](live-state.md) — summaries, statuses, context, usage, limits.

- [Desktop daemon lifecycle](desktop-daemon.md) - discovery, detached launch, authentication, shutdown.

- [Channel artefacts](artefacts.md) — filesystem-backed files and isolated previews.
