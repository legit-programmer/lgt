---
id: 20261021-artefacts
title: Channel artefacts
tags: [backend, desktop, api, security]
created: 2026-10-21
updated: 2026-12-31
related: [20261008-context-and-sessions, 20261008-gateway-http, 20261008-screens, 20261025-focus-mode, 20261008-attachments]
summary: Filesystem artefacts, agent announcements, isolated previews and channel viewer.
---

# Channel artefacts

`lgt/artefacts.py` owns setup, safe paths, recursive discovery, metadata, bounded
reads and complete `lgt-artefact` messages. Each channel uses its current
`<cwd>/.lgt/artefacts/<channel_id>`; filenames are identities, not database rows.
`listing` returns files newest first by modification time (`modified_at`, UTC ISO), ties alphabetical. External rename/removal is reflected by subsequent listings. Cwd changes select
the new folder; old files remain untouched. Files are never relocated automatically.

`read` returns bytes only if the file stayed the same while it was read; otherwise the
API answers `409 artefact_changed`. It compares path stats with path stats in full
(`_stamp`), and an open file with its path without `st_ctime` (`_same_file`). On Windows
`os.stat` puts the creation time in `st_ctime` and `os.fstat` the last change, so the two
differ for any file changed after it was created.

`Orchestrator._execute` sets up and injects instructions before every turn.
`_append_output` splits an announcement off each completed message with `artefacts.split_announcement`. The block may be the whole message, or end it after the reply, because agents often add it to their answer instead of sending it alone. Only a block that starts a line and has nothing after it counts, so quoted examples stay inert. The saved text keeps the prose. It validates the announcement and publishes the
live-only `artefact_open` frame for both creation and update. The persisted message
also retains metadata for history. `mutate_artefact` serializes rename/delete in the
mailbox and publishes `artefact_changed`.

`gateway.py` exposes authenticated list/content/mutations and HTML preview tickets.
The short-lived single-use preview route is the sole artefact authentication
exception; its response is always sandboxed with no same-origin privileges.
HTTPS external assets work, but fetch, forms, nested frames and native commands do
not. See [API reference](../../../docs/backend-reference.md#channel-artefacts).

Related: [context](context-and-sessions.md), [gateway](gateway-http.md),
[screens](../desktop/screens.md).

## Desktop viewer

`ArtefactsTab.tsx` lists the channel folder, rechecking every three seconds while
visible and on backend notifications. Selection is scoped to channel and cwd.
Rows show the folder, relative modified time and size; order is the backend's newest-first, never re-sorted in the UI. Missing files show a recoverable message; the list always reflects current disk
contents. Rename and delete dialogs show the selected file's relative path, and
the viewer follows backend events after a mutation. A pending confirmation closes
if the selection or channel folder changes or if the list reports that the file
is gone or has a different revision. Historical artefact messages have an Open button.

`DetailPanel` adds Artefacts alongside Agents and Runs. Opening it hides the left
sidebar and divides the desktop equally between chat and viewer. Phone layouts
show the viewer full-width with a close action. Live creation and update frames
open/reopen the active channel's file; other channels get a toast without navigation.
Replayed durable messages do not steal focus.

Markdown reuses React Markdown/GFM. HTML uses a sandboxed iframe pointing at a
single-use server preview capability, never srcdoc or the app's own origin.
`PdfArtefact.tsx` lazy-loads PDF.js with page and zoom controls; the worker, CMaps,
fonts and wasm decoders are bundled locally by the Vite `pdfjs-assets` plugin.
The desktop CSP permits preview frames and the bundled PDF worker; it does not
permit arbitrary inline scripts in the main app.

**Attach this version** copies the preview's server-issued revision to an unsent
[attachment](attachments.md) in the current conversation. The viewer and draft
show the relative path and revision. The composer keeps the user's text, mentions
and reply, and the user sends or removes the attachment there. If the source has
changed before capture, the viewer asks for a refresh. Once captured, the copied
bytes are independent of the artefact folder.

At phone width, the action sits above the preview and the path and revision wrap.
Successful capture closes the detail sheet and focuses the composer. The action
and discard button have touch-sized targets and the existing swipe, Android back,
input sizing and safe-area behavior apply.

## Focus mode

Quiet turns ask agents to announce the main completed artefact as their final reply, with other files available in the Artefacts panel. Intermediate announcements are discarded with other progress text; the committed final announcement still opens the viewer. Focus-on turns retain per-update announcements. See [Focus mode](focus-mode.md).
