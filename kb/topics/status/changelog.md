---
id: 20261008-changelog
title: Changelog
tags: [status]
created: 2026-10-08
updated: 2027-01-02
related: [20261008-open-gaps, 20261008-mutable-channel-cwd, 20261008-conventions]
summary: Chronological record of what changed in the repo, by commit, so an agent can tell what is new and what superseded the original spec.
---

# Changelog

> Summary: Chronological record of what changed in the repo, by commit, so an agent can tell what is new and what superseded the original spec.

Add new entries at the top. Use `git log --oneline` for the full history.

## 2027-01-02

- Let Everything repeat work, such as a check every weekday at 9. The person asks for it in the chat, and the panel and Settings list it with Pause and Delete. It runs while Lgt is open, and a missed time is made up once. See [Repeating work](../backend/everything.md#repeating-work).
- Load a conversation's history again after its first load failed. One dropped request used to leave the conversation without its history until the app restarted. Opening it again, or the connection coming back, now retries. See [Client state and socket](../desktop/client-state.md).

## 2026-12-31

- Fix artefacts that couldn't be opened or attached on Windows once they had been edited. The read compared the creation time of the path with the change time of the open file, so it reported a change nobody made. A new file could hit it too, which made `tests/test_artefacts.py` fail now and then. See [Channel artefacts](../backend/artefacts.md).

## 2026-12-27

- Let Everything use connected apps itself, following each app's own setting. It looks things up in its reply. A change waits on a card with the exact content until the person approves it, and so does work that follows from what an app returned. Check-ups don't open the apps. Tried against a stand-in for Composio only. See [Connected apps](../backend/connections.md#everything-in-the-apps).
- Take away file reading, web search, the shell and the person's own MCP servers from Everything on Codex and Gemini. Only Claude Code did that before. See [Harness adapters](../backend/harness-adapters.md#chat-only-turns).

## 2026-12-26

- Show the real Gmail, Google Drive, Outlook and OneDrive logos in **Settings → Connected apps**, in place of a mail and a file icon. They ship with the app. See [Ember design system](../desktop/design-system.md).

## 2026-12-25

- Add **Settings → Connected apps**: connect Gmail, Google Drive, Outlook or OneDrive once with your own Composio key, and every Claude Code and Codex agent can use it. Apps start read only, and the key stays in the daemon. Tried against a stand-in for Composio only. See [Connected apps](../backend/connections.md).
- Let the desktop and phone apps open web links. The opener permission had no addresses in its scope, so a click on a link did nothing.
- Keep Lgt in the system tray when its window closes. The icon gets an amber dot while an agent needs you, its menu lists those questions, and a notification shows a new one while the window isn't in front; clicking it opens the conversation. Settings → Window turns notifications off. Starting Lgt again shows the open window. See [Tray icon and notifications](../desktop/tray-and-notifications.md).
- Give agent statuses the `question` behind "needs you", also while the agent is busy again. Everything's question cards and proposals now count, and questions on tasks Everything handed out don't, because Everything passes them on. See [Live state frames](../backend/live-state.md).
- Mark replies as read only while the desktop window has the focus, so a question in an open window behind others isn't marked read unseen.
- Show each agent's Ember, CLI and model in the "Primary agent" menu of Everything's proposals, like every other agent menu.
- Keep long channels fast. Publishing an event no longer reads the channel's whole log, every run and the whole search index: in a channel with 11,000 events it went from about 640 ms to 4 ms. The database moves to version 4, which rebuilds the search index once. See [Event store](../backend/event-store.md).
- Make search find messages by the beginning of their words, in any order. "slow zoom" finds "the zoom is slow", "screenshot" finds "screenshots", and quotes keep words together. A hit's excerpt starts at the match.
- Keep track of work that quitting cuts off. Runs stopped by quitting end with error code `interrupted`, Everything asks on the next start whether to pick its tasks up again and gives an answer it still owed, and the sidebar's Quit asks first while agents are working. See [Run lifecycle](../backend/run-lifecycle.md).
- Give every agent an **Ember** for an avatar: a dark coal whose glow and eyes show what the agent is doing. Existing agents switch on the first start, and DiceBear is gone from the app. See [Ember design system](../desktop/design-system.md).
- Make the desktop UI say and draw the same thing the same way: one bubble for the person's messages, one set of words and glyphs for runs and for CLIs, one name for Everything, one header layout for channels and DMs, one frame for every page, one width for run cards, and amber for every selection. See [Ember design system](../desktop/design-system.md).
- Quiet the UI: disabled primary buttons are grey, Focus on no longer looks like Send, sidebar channel rows keep one height, folder paths stay on one line, and the "Latest reply" label is gone. Code blocks have a Copy button, and task lists show only their checkboxes.
- Add two agent statuses, **done** and **needs you**. An agent shows one of them after it replies, until you read the reply; "needs you" means the reply ends with a question for you. See [Live state frames](../backend/live-state.md).
- Fix what looked broken in the desktop UI: Steer and Cancel no longer cover a queued message on a phone, toasts sit above the composer instead of on Send, the person's avatar keeps its circle in the light theme, and counts read "1 tool" and "1 line". Saved messages, sidebar previews and search hits show plain words instead of Markdown marks (`plainText` in `lib/format.ts`), and backend errors start with a capital.
- Set Everything's task capsules side by side under the bubble, in a fill of their own. Beside others, a capsule's details open below the row.
- Show work Everything handed over as a slim capsule under its message, instead of a card that looked foreign to the chat. It grows on hover, focus or tap to say what the work is and who has it.
- Make Everything's side panel calm: each connected channel is a short row whose summary opens on request as Markdown, with its actions in a menu. New summaries are written with headings and bullets instead of one block of text.
- Replace the system dropdowns with the app's own menus in Everything, its proposals, the new-channel dialog and onboarding. Agents show their avatar, CLI and model. See [Ember design system](../desktop/design-system.md).
- Let Everything read the threads and messages of its connected channels, so it answers "how is it going?" from the work itself. The last part of each open thread is in every prompt; the `read` action fetches more without a message in between.
- Let Everything check on work it handed out. It looks when a thread has news, goes silent, or a look it scheduled is due, at most every 30 minutes by default, and stays quiet unless the person would want to know.
- Let Everything choose focus mode for each thread it starts, without changing the channel's setting.
- Let Everything run on its own CLI, model and reasoning effort. `PATCH /everything` accepts `runtime` and `check_ups`.
- Add **Settings → Everything** to change its agent, alias, backend, model, reasoning, check-ups and channels any time after setup.

## 2026-12-24

- Deliver Everything's work to a busy agent at once: steer it into the running turn, or stop that turn when its CLI can't be steered. Other messages still queue.

- Show **Delivered** and **Seen** under messages sent to Everything. Runs now record the messages they picked up (`delivery_seqs`). The typing bubble says what Everything is doing, such as "Working on it" or "Handing it over".

- Add **Everything**, one messaging-style conversation that hands work to connected channels, shows each task's live status, opens its channel in the side panel, and reports back. It can ask questions and propose channels and agents for approval, and answers to `@chief` from any channel or DM. See [Everything](../backend/everything.md).

## 2026-12-23

- Keep queued DM requests out of earlier skill prompts and resume cursors until they are delivered or explicitly steered.
- Keep queued replies and handoffs in raw context until delivery so a checkpoint during overlapping work preserves the next turn's assignments.
- Prevent agent replies that mention their own handle from sending work back to themselves in DMs and channels.

## 2026-12-22

- Preserve ordinary draft uploads and previews when switching between channels and direct messages.
- Keep edits submitted while a steered message is awaiting acknowledgement by rebuilding the next prompt from the corrected history.
- Keep deleted messages out of search and sidebar previews after text-only edits. Refresh existing search indexes on upgrade and show the latest text after an explicit restore.
- Add **Send once to** for regular channels on desktop and phone. A selected member gets the message through the normal queue while the channel primary keeps follow-ups.

## 2026-12-21

- Complete agent retirement across active and archived channels and resume cleanup when retirement is retried.

- Cancel pending deliveries visibly when Fresh context or `/new` discards their instructions. The original messages stay in scrollback, and cancelled handoffs leave channel ownership intact.

- Route ordinary agent mentions followed by a colon or period, giving exact handles priority.

- Add **Attach this version** to the artefact viewer. Capture the displayed revision as an unsent channel attachment, preserve the composer's recipient and draft, and ask for a refresh if the source changed before capture.

## 2026-12-20

- Publish a GitHub release on every push to main (`.github/workflows/release.yml`): tests, Windows installers, a signed arm64 APK, and an auto-incremented patch version. Fix four backend tests that had drifted from the code (a test store missing `default_checkpoint_mode`, a Windows-only path assertion, a routing prompt that now says "original", and the always-built checkpoint invoker).

- Allow plain HTTP in Android release builds so the phone can pair with a workspace over the local network; the token is unencrypted on that network, so HTTPS remains the recommendation on untrusted networks.

- Fix phone-width layout found in a full 390px and 360px audit: stack the agent form's paired fields, CLI cards and onboarding templates so status chips no longer cover CLI names; wrap the Settings sections so Connection is reachable; scroll wide Markdown tables instead of breaking words mid-letter; give the composer's slash and mention menu a solid fill; use 16px text areas and selects; and clip the app shell so the sliding artefacts sheet can't leave a phone zoomed out.

- Use a background and stronger text for the selected sidebar row, with a separate keyboard focus outline.

- Keep Jump to latest visible as the action when new activity arrives, and mark the latest visible agent reply.

- Keep the active conversation visible in folded navigation, wrap long names at compact widths, and keep the phone drawer toggle usable during pane changes.

- Show a compact agent roster, labeled run thread links and a thread action that focuses the conversation composer while preserving its draft.

- Group channel and DM navigation, adapt side panes to available width, preserve drafts and scroll across inspector changes, and show recorded thread context.

- Close a pending rename or delete confirmation when a live artefact opening changes the selection or the listed file disappears or changes revision. Confirmations display the file's relative path.

- Apply corrections, deletions and full retractions to checkpoint summaries even when the edit is in the raw tail. Cold rebuilds skip older checkpoints that missed a covered edit.

- Preserve composer edits made while a channel reply, direct message, or skill invocation is sending.

## 2026-12-19

- Sort the channel artefact list newest first using a new backend-owned `modified_at` field, and restyle the list rows (icon tile, folder, relative time, human size) instead of unstyled default buttons.

## 2026-12-15

- Make palette search jumps reveal and highlight exact progress messages and tool calls in their owning run thread, including loaded older history, while keeping human messages and final replies in the channel.

- Acknowledge the latest timeline seq after returning to the bottom or becoming visible again, without waiting for another event. Cancel the 400ms read debounce when scrolling away, hiding the window, or switching channels.

## 2026-12-14

- Add an off-by-default Finished work inbox across open channels and DMs. Server-side terminal run provenance excludes agent-only and explicit skill follow-ups, durable review records are independent of read cursors, and authoritative WebSocket snapshots replace the list on reconnect. Settings enables the inbox; the sidebar opens it, and each item jumps to its result or terminal failure/cancellation.

- Add owner Saved messages: idempotent save/unsave for human and agent messages, shared across paired devices and restarts. Current authorized excerpts are resolved from the log; jump to the exact conversation message or its run thread without dispatching work.

- Keep queued channel assignments visible in resumed Focus-on turns after an earlier, separate task-owner turn saw their messages as background. `assigned_messages` uses the delivered batch rather than the resume history cursor, while preserving edits, reply/transfer metadata, reset and cold-context bounds, and separate ownership.
- Send an authoritative queue snapshot for every subscribed channel at WebSocket connection, including empty pending lists. Reconnecting after offline delivery or cancellation clears stale queued badges and Steer/Cancel actions, including after replay overflow.
- Preserve live timeline events when loading an older history page fails, so reconnect cursors stay consistent with displayed history and the failed page can be retried.
- Keep the latest run status when loading older timeline pages, without overwriting newer or live run state, so finished runs do not appear queued or working with a Stop button.

## 2026-12-10

- Closing the desktop window now asks whether to keep the workspace running in the background or quit and stop agents, with "Remember my choice". Settings has a new **Window** section to change it (`components/ClosePrompt.tsx`, `closeAction` in `store/ui.ts`). The sidebar power button is unchanged and always quits.
- Added Claude plan usage. `ClaudeRunner` turns the CLI's `rate_limit_event` into a `limits` snapshot (5-hour as `primary`, weekly as `secondary`), and the catalog reports `rate_limits: true` for Claude. The Agents tab card now shows the 5-hour and weekly usage bars up front and moves token figures behind a **View more** toggle; the context-window meter was removed, since cached tokens made it misleading.
- Plan limits are now fetched at backend startup (`refresh_limits_on_start`, default on): Codex through `account/rateLimits/read`, Claude through one minimal tool-free Haiku turn, so the usage bars are filled before any run.

## 2026-12-08

- Added message steering. A queued message for a busy agent can be steered into its running turn (`POST /channels/{id}/messages/{seq}/steer`, `steerable` on queue items, `delivery_steered` event, Steer button on queued messages). Codex uses app-server `turn/steer`; Claude keeps stream-json stdin open until its first result. If the turn ends first, the message stays queued. Resumed sessions skip steered messages, and with Focus off an answer given before the steering input is kept as its own reply.

## 2026-11-28

- Added a Settings page (sidebar gear, `#/settings`) holding profile, appearance, checkpoint, device and connection settings. Its Checkpoints section chooses the CLI (Claude Code or Codex) and model that write checkpoint summaries, through `GET`/`PATCH /workspace/settings` and a `workspace_settings` frame; the choice is stored in the new `workspace_settings` table. The other CLI remains the fallback with its configured model. The devices dialog became a section, and the sidebar's connection button moved into Settings → Connection.

## 2026-11-26

- Checkpoint selector descriptions now state the context-versus-token-cost tradeoff of each mode.
- Added a Focus tooltip and per-channel checkpoint selection in channel and DM headers.

## 2026-11-22

- Discover user-installed Codex for models, runs, skills and checkpoints, including Windows npm native executables. Rescan refreshes the selected path; missing or incompatible CLIs report errors without preventing backend startup. Remove the Codex executable dependency from development and release installs while retaining the pinned Python SDK. Surface discovery errors in the agent UI.

## 2026-11-10

- Resume Codex sessions without returning historical turns, preserving native model context while avoiding the 1 MiB host limit. Invalidate sessions when resume fails during startup, and report the host error through SDK stderr. Regression coverage uses the real SDK with a fake large-history server and verifies cold recovery after startup failure.

## 2026-11-08

- Accept an artefact announcement at the end of an agent's reply, not only as a message of its own. The reply keeps its text and gets the Open button. The agent instructions now say to end the reply with the block.
- Add Ctrl+B to show or hide the left sidebar and Ctrl+Alt+B for the right panel. Both buttons name the shortcut in their tooltip.
- Make the divider between the conversation and the artefact panel draggable. It works with the keyboard too, double-click resets it to half, and the width is remembered.
- Collapse long messages from the person to a fixed height, with a fade at the bottom and a Show more / Show less toggle.

## 2026-11-07

- Show images returned by tools (MCP screenshots and the like) as thumbnails under the tool row, with a full-size viewer. They are stored as attachments of the `tool_result` event. Codex no longer fails with `Invalid JSON-RPC line` when a screenshot makes an app-server line exceed `ndjson_line_limit`: `sdk_host.py` spools the line and lifts its images out. Run failure messages are cut to 500 characters.
- Treat Codex's generated images (`imageGeneration` items, whose `result` is bare base64) as tool images too. An image-generation run no longer fails with `Codex process closed stdout … SDK host failed: 2`, and the picture shows under the tool row.

## 2026-11-02

- Leave the final reply out of run threads, since it already sits in the channel, and fix thread messages being squeezed into a narrow second column.
- Add `final_seq` to terminal run statuses from `_finish`, closing D7. Track each run's last committed message and exclude commentary from Focus-on final replies. Add coverage for both Focus modes, unlabelled replies, empty runs, terminal text, failure, cancellation, and tracking cleanup. Tests were not run at the user's request.

- Fold each run's progress messages and tool calls into a Slack-style thread opened in the right column (`ThreadPanel.tsx`), leaving only the final reply and a thread link in the channel. Add a Jump to latest button to the timeline. Finished runs thread once the backend reports `final_seq` (gap D7); until then they stay inline.

## 2026-10-31

- Show message-shaped skeleton rows while a timeline page loads, instead of the "Loading earlier messages…" text. The pulse is stepped to keep GPU use low.
- Start fresh WebSockets at an acknowledged durable head instead of replaying channel history (D2). Preserve missed-event replay on reconnect, advance the cursor on replay overflow, and refresh timelines after subscription to close the startup race. Older history remains paginated on scroll.

## 2026-10-26

- Show the person's messages on the right of the timeline (avatar, name, bubble, attachments and Reply mirrored) and keep agent messages on the left. CSS only, in `styles/components.css`.

## 2026-10-25

- Add per-channel and DM [Focus mode](../backend/focus-mode.md), default off. Quiet turns retain final replies and tool summaries, discard intermediate activity before logging/streaming, and rebuild context without native session reuse. Both headers expose the saved mode; toggles apply to new turns.

- Require channel agents to explicitly ping the requesting agent with results after handoffs, delegations, and direct mentions, including blocked work; avoid acknowledgment loops and preserve ownership when reporting back.

## 2026-10-21

- Add the Artefacts tab with a 50/50 desktop view, Markdown rendering, sandboxed HTML, lazy PDF.js previews, rename/delete, live reopening on updates, historical Open buttons, and filesystem refresh. Bundle PDF assets for offline use.

- Add channel-scoped artefact folders, automatic setup and agent instructions, completed-message announcements, filesystem list/rename/delete/content APIs, and isolated HTML preview capabilities.

## 2026-10-18

- Remove the model router, random fallback, and generated starter suggestions. Require channel members and explicit primary selection before conversation; keep primary dispatch during overlapping tasks and preserve agent handoff/delegation. Separate checkpoint CLI settings from removed router settings.

## 2026-10-15

- Add README screenshots (`docs/screenshots/`): a dark and a light channel and the new-agent form, taken in headless Edge against a scratch backend with scripted custom-harness agents, so no model calls.
- Probe custom agents at startup and keep one unprobeable agent from breaking the WebSocket: after a restart, context stats for a custom agent raised `harness custom is not probed`, which aborted every connect, so agent cards showed no context or usage.
- Stop oversized Claude tool results from failing the run: a tool result over `ndjson_line_limit` (usually an image read inline as base64) becomes an "output omitted" result instead of `claude exited 1 (NDJSON line exceeds … bytes)`. Other oversized lines still fail.
- Rework the channel view after a UI critique: the conversation loses its pane box and sits on the window ground with a top fade and a hover-only scrollbar; Reply shows on hover; your messages take a faint fill instead of an outline; the top bar keeps only the primary pill, with a divider before the caption buttons; agent cards show now, last run, context and all-channel usage, with Remove in a ⋯ menu; Quit sits apart; the composer starts at one line; frosted surfaces collapse to a chrome and a pane level.
- Make the light frosted window readable over dark wallpapers: a heavier light Acrylic tint, a paper ground behind the shell, and more opaque light side panels.
- Add a frosted window on Windows: a transparent window with Acrylic, tinted side panels, and a **Frosted window** toggle in the channel menu and the command palette. Make the working label static and step the working dots, because their per-frame repaints, not the blur, cost the GPU.
- Support inline `<@agent_id:handoff>` and `<@agent_id:delegation>` in normal agent prose. Dispatch only after message completion, preserve task context and ownership checks, and render known targets as `@handle` in the desktop. Keep legacy transfers compatible and cover streaming, routing and rendering with tests.

## 2026-10-14

- Add a KB TODO note, starting with improving agent-to-agent delegation and handoff.
- Simplify the startup screen to a mark, title, caption and progress bar. Replace the native selects in the agent hover panel with model cards and a segmented reasoning meter, and show reasoning in the agent form as a segmented control.

## 2026-10-13

- Add harness-owned skill discovery for Codex and Claude, including scoped Claude plugins and legacy commands, native enabled state, source identity and partial discovery errors.
- Add channel/DM skill catalogs, explicit invocation APIs, primary defaults, eligible-agent selection, backend/new-agent actions, isolated turns and unchanged channel ownership.
- Check declared tool requirements and native Claude Skill access; retain unknown requirements and harness runtime enforcement. Normalize permission denials and expose explicit recovery actions. Revalidate queued installations and preserve transcripts through guarded backend switches.
- Cover discovery, provenance, routing, permissions, queue changes, native inputs, strict HTTP contracts and composer workflows with model-free tests.
- Verify 226 backend tests (excluding two existing POSIX process tests reproduced on unchanged HEAD), 49 desktop tests, the production build, and native Codex discovery without model calls.

## 2026-10-12

- Build the desktop app for Android and iOS as a paired-only client. Compile out the daemon launcher on mobile, split desktop and mobile capabilities, and commit the generated Android project and mobile icons.
- On a phone without a pairing, show **Pair with your workspace**, and scan the pairing QR with the camera; **Disconnect** replaces **Use local workspace**.
- Add the phone layout: sidebar drawer, panel sheet, compact top bar, safe areas, dynamic viewport height, 16px inputs, Android back-button handling, and touch-visible controls.
- On phone-width touch screens, swipe right for the sidebar and left for the channel panel, replacing both top bar toggles; panels slide in from their side.
- Replace `window.prompt` for host paths with an app dialog, and save attachments on mobile through the system picker (Android) or the app's Documents folder (iOS).
- Reuse the FastAPI gateway for authenticated remote clients, with configurable inbound listening and advertised pairing addresses.
- Persist named device credential hashes; local desktop administration creates, lists, renames and revokes connections. Revocation immediately closes device sockets and survives restarts.
- Add Settings → Devices with QR codes and verified pairing-code import into local storage. Paired clients skip local launch, use host filesystem paths, and quit without stopping the backend.
- Preserve loopback-only development and local-only launch tokens, device administration, and shutdown.
- Add whole-message and selected-text replies with backend quote previews, immutable text-only snapshots, a 4,000-character cap ending in `truncated..`, automatic author targeting, composer removal/draft retention and prompt context. Explicit reply mentions override the author; quoted mentions/tools never route work.

## 2026-10-11

- Persist one primary agent per channel. Follow-ups and new tasks stay with it after completion, without a router call. Explicit selections, accepted handoffs, and router assignments are the only ownership transitions.
- Route ambiguous messages through the router while independent tasks overlap; delegated work stays attributed to its parent. Version checks protect newer selections from delayed transfers and routing results.
- Add a shared agent transfer protocol, current roster/policy/assignment context, ownership and transfer history, and the channel header's primary/router indicator and automatic handoff toggle.
- Migrate existing databases additively, preserve ownership through restarts, and test routing, delegation, delayed acceptance, concurrency, shared-user state and frontend snapshots. Two pre-existing POSIX process tests also fail on unchanged HEAD in this container.

### Change agent model and reasoning from chat

- Add nullable persisted agent reasoning effort, per-model modes and defaults, a provider-preserving inference PATCH endpoint, and per-agent model catalogs.
- Send supported settings to Codex, Claude and custom harnesses. Existing null-effort fingerprints remain compatible; changed settings apply to the next run and trigger cold context rebuilding.
- Add a frosted transparent hover panel over agent identities with model selection, a stepped reasoning slider, keyboard access, and server-confirmed state. Unsupported controls display automatic reasoning.
- Validate catalog, migration, endpoint errors, busy-run snapshots and adapter arguments with focused backend tests; verify hover editing and server acknowledgment with focused desktop tests.


## 2026-10-10

- Use locally bundled Claude, Gemini and Codex logos throughout provider selection and metadata, with a theme-aware Codex mark and a terminal fallback for custom CLIs.
### Start the backend with the desktop

- The Tauri shell discovers or launches a persistent backend through owner-private `daemon.json`, with health identity and version checks and a per-launch token.
- HTTP, attachment fetches, and the initial WebSocket frame authenticate in daemon mode. Manual backend startup remains supported.
- Normal window close leaves runs active. **Quit Lgt** requests graceful shutdown. Daemon logs rotate under the workspace data directory.
- A frosted startup overlay shows **Setting up your Lgt workspace**, with an animated Lgt mark, reduced-motion support, and Retry on failure.
- Release packaging includes a real standalone Python runtime, pinned dependencies, and backend source.
- D1's startup and shutdown contract is implemented. Tray controls, notifications, start at login, and automatic restart after updates remain follow-up work.

## 2026-10-09

### Frosted composer, quieter messages, Critters avatars

- The composer floats over the timeline as frosted glass (12px blur), so scrolled messages show through it, blurred. The pane itself no longer has a backdrop filter.
- Your messages lose the amber fill and get a quiet hairline outline.
- Avatars:
  - The default DiceBear style is Critters (CC0).
  - The backend migrates existing default `bottts` avatars once (`PRAGMA user_version` 1).
  - The desktop moves to `@dicebear/core` 10 with lazily loaded `@dicebear/styles` definitions.

### Top bar and black ground (desktop)

- On Windows the window is frameless (`tauri.windows.conf.json`).
- `components/TopBar.tsx` merges the title bar with the app chrome:
  - sidebar toggle, back/forward and the "new" menu on the left;
  - the view's title and actions, portaled from each screen, in the middle and on the right;
  - window controls at the far right.
- The in-pane conversation and agent-form headers are gone.
- The sidebar can collapse, and Alt+←/→ navigate the view history.
- The window ground is pitch black with no backdrop glows.

### Window glass tried and dropped (desktop)

- `8b592f5` made the window transparent with OS acrylic, so the side panels were frosted over the desktop.
- `b62515b` switched to a focus-only blur to cut the DWM GPU cost.
- The owner then dropped the effect, and both commits were reverted. The window is opaque again, with solid side panels as in the design.

## 2026-10-08

### Knowledge base

- Added `kb/` (this knowledge base), `AGENTS.md` and `CLAUDE.md`.

### `7396a2b`: profile and archive restore (desktop)

- The display name can be edited from the sidebar footer (`PATCH /me`).
- Archived channels can be restored from the palette.

### `75307e0`: desktop docs and new gaps

- Added `desktop/README.md`.
- `design/backend-gaps.md` gained the open section D1–D6.

### `92f74e5`: media over CORS and client tests

- Thumbnails and downloads load as blob URLs.
- Added vitest suites for the workspace store and formatting.

### `21481d3`: layout polish

- The view is synced to the URL hash.
- Paths truncate in the middle.
- The model picker gets its own row.

### `eec8f95`: desktop app scaffold

- Tauri v2 + React app in `desktop/`.
- Ember tokens and components.
- Typed client and WebSocket store.
- All five design screens, plus the palette.

### `8078244`: backend contracts for the desktop

- Claude, Gemini and custom adapters, plus harness discovery and catalogs.
- Enforced tool allowlists, `allowed_origins`, and agent identity (avatar, hue, extra args, auto-DM, retirement).
- Channel summaries with read cursors; agent status with activity.
- Enriched run payloads with structured errors; normalized tools; routing explanations.
- Context stats; token usage and plan limits, replacing `cost_usd`.
- FTS search, run logs, a command registry, and rename/unarchive.
- Templates and bootstrap, suggestions, the profile, and attachment quotas, retention and thumbnails.

### `9c974c5`: initial import

- The original Codex-only backend: store, orchestrator, router, context, gateway, process host, checkpoints.
- Also changing a channel's cwd (superseding the spec's immutable cwd), member removal, visible and cancellable queued deliveries, and attachments.

## Related

- [Open gaps](open-gaps.md) — what is still missing.
- [Mutable channel cwd](../decisions/mutable-channel-cwd.md) — the main spec override.
- [Conventions](../operations/conventions.md) — how to add entries.
