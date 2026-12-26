---
id: 20261008-screens
title: Screens and features
tags: [desktop, ui]
created: 2026-10-08
updated: 2026-12-26
related: [20261008-timeline-model, 20261008-live-state, 20261008-design-system, 20261008-open-gaps, 20261013-skill-invocation, 20261021-artefacts, 20261025-focus-mode, 20261208-message-steering, 20261224-everything, 20261225-tray-and-notifications, 20261225-connections]
summary: Which desktop/src/features file implements each screen of Lgt Screens.pdf and the Settings page, which backend routes each uses, and which design elements are deliberately omitted.
---

# Screens and features

> Summary: Which desktop/src/features file implements each screen of Lgt Screens.pdf and the Settings page, which backend routes each uses, and which design elements are deliberately omitted.

## Workspace layout prototype (local review)

At 1120px and above, the sidebar, timeline and inspector can scroll separately. At 761–1119px, details start closed and temporarily take the sidebar's place beside chat. At 760px or below, both panes overlay chat. At 600px or below the channel header uses a second row for actions. See `lib/usePaneLayout.ts`, `App.tsx`, `TopBar.tsx` and `styles/app.css`.

Channels and direct messages collapse separately and keep their selected conversation visible. A selection via history or search reveals its group. At tablet and phone widths, the conversation title and the active navigation row can wrap onto two lines. Unread counts, active work and agent states use the server frames. Stop shares the live run header’s wrapping layout with the agent and status. The composer resizes when its available width changes. The panel supports left and right arrows between tabs. Back from a thread restores the previous tab, while × closes the panel. Run thread links carry update and tool counts. The thread’s **Compose in** button focuses the existing conversation composer and dismisses the sheet on phones. The composer labels the destination even when the draft has text.

## Map

The composer lists skills across Codex and Claude installations through `/` and `/list`. Server-provided eligibility drives default execution and `SkillDialog.tsx` choices. `SkillRecovery.tsx` exposes explicit retry/settings actions after permission failures. Agent forms support a requested backend and creating an agent directly for a channel. See [Skill discovery and invocation](../backend/skill-invocation.md).

| Design screen | Files | Backend |
| --- | --- | --- |
| Sidebar: DMs, channels, footer | `features/sidebar/Sidebar.tsx`, `ProfileDialog.tsx` | Channel summaries, agent statuses, `PATCH /me` |
| 1. Channel view and detail panel | `features/channel/ChannelScreen.tsx` (headers, cwd menu, primary indicator and handoff toggle), `Timeline.tsx`, `blocks.tsx`, `Composer.tsx`, `DetailPanel.tsx` (Agents and Run tabs), `ThreadPanel.tsx` (a run's thread), `RenameDialog.tsx` | Events, messages, members, cwd, queue, cancel and steer delivery ([steering](../backend/message-steering.md)), runs, run logs, limits, rename, archive, server-computed routing state and `allow_handoff` channel patch |
| 2. DM view | `ChannelScreen.tsx` (`DmHeader`) | `context` frames (messages in context, tokens), `/new` |
| 3. New or edit agent | `features/agents/AgentForm.tsx` | `/harnesses`, `/harnesses/scan`, `/harnesses/custom/probe`, `POST /agents`, `PUT /agents/{id}`, `/agents/{id}/retire` |
| 4. Empty channel | `features/channel/EmptyChannel.tsx` | `/cwd` and channel membership/primary state |
| 5. Onboarding | `features/onboarding/Onboarding.tsx` | `/harnesses`, `/templates`, `/bootstrap` |
| New channel | `features/channel/NewChannelDialog.tsx` | `POST /channels` with nonempty members and explicit `primary_agent_id` |
| Saved | `features/saved/SavedScreen.tsx`, `SaveMessageButton.tsx` in channel/thread message actions | `GET /saved-messages`, saved-message PUT/DELETE and complete `saved_messages` frames; jump to channel/seq (thread when folded, archived read-only) |
| Ctrl/⌘ K palette | `features/palette/CommandPalette.tsx` | `/search`, `/unarchive` |
| Finished work (opt-in, sidebar link, `#/finished-work`) | `features/finished-work/FinishedWorkScreen.tsx` | `GET/PATCH /finished-work`, `POST /finished-work/{run_id}/review`, authoritative snapshots; opens existing timeline at the result anchor |
| Settings (sidebar gear, `#/settings/<section>`) | `features/settings/SettingsScreen.tsx`, `EverythingSettings.tsx`, `AppsSettings.tsx`, `DevicesSettings.tsx`, `ConnectionDialog.tsx` | `PATCH /me`, `GET`/`PATCH /workspace/settings`, `/harnesses`, `/connection`, `/devices`, `/everything`, `/connections` |

**Shortcuts** (one `keydown` handler in `App.tsx`): Ctrl/⌘ K opens the palette; Ctrl/⌘ B shows or hides the left sidebar; Ctrl/⌘ Alt B shows or hides the right panel; Alt ← / → go back and forward. The B shortcuts match the physical key (`event.code`), because Alt changes `event.key` on some layouts. The sidebar and panel buttons name their shortcut in a tooltip and in `aria-keyshortcuts`.

## Settings (`features/settings/SettingsScreen.tsx`)

The sidebar gear opens a page with a section list and one section at a time:
- **Profile:** display name (`PATCH /me`).
- **Appearance:** theme and, on the Windows shell, the frosted window. These are this window's local preferences (`store/ui.ts`), the same ones the sidebar and channel menu toggle.
- **Window:** desktop app only. Whether to notify when an agent needs you, and what closing the window does. Both are this window's local preferences. See [tray icon and notifications](tray-and-notifications.md).
- **Everything:** agent, alias, backend, model, reasoning, check-ups and connected channels for [Everything](../backend/everything.md), or a button to set it up (`EverythingSettings.tsx`, `PATCH /everything`). A backend that isn't installed isn't offered. Picking one starts on its default model; **Same as the agent** goes back.
- **Connected apps:** the person's Composio key, and Gmail, Google Drive, Outlook and OneDrive, each with its own logo and what agents may do in it (`AppsSettings.tsx`, `/connections`); see [Connected apps](../backend/connections.md). The key field shows only on the workspace computer. The sign-in page opens in the person's browser through `lib/external.ts`, and a link to it stays in the row. On a phone the access choice sits on its own line under the app.
- **Checkpoints:** the summary model. CLI cards for Claude Code and Codex, then the selected CLI's catalog models plus `default · <configured model>`. Each click sends `PATCH /workspace/settings` and shows the server's answer; a rejected choice keeps the saved one and shows the error. Below it, the configured limits and default mode, read-only. The channel's bookmark popover links here.
- **Finished work:** workspace-wide inbox toggle, off by default. Reviewed runs stay reviewed after restart or toggling. The sidebar lists the awaiting-review count when enabled; clicking a row’s result opens its conversation without marking the run reviewed. The per-channel Runs panel is separate and unchanged.
- **Devices:** only for the local administrator (`/connection`), the former devices dialog.
- **Connection:** the backend address and the pairing dialog, which used to be a sidebar button.

## Top bar

`components/TopBar.tsx` holds the sidebar toggle, back/forward and the "new" menu. Each screen portals its header into it through `TopBarSlot`:
- **Channel:** `#name`, working count and cwd menu as plain grey text, the primary pill; search, panel toggle, more, then a divider before the caption buttons.
- **DM:** avatar, handle, status, CLI and model, cwd, context stats as plain grey text, then the same actions as a channel in the same order. Edit and Fresh context are in the ⋯ menu, on phones too.
- **Agent form:** "New agent" or "Edit …"; Retire.

Both channel and DM headers include `FocusModeToggle.tsx`. It patches `focus_mode` and waits for saved server state; the mode defaults off and affects the next turn. Quiet replies include names/counts tool summaries. See [Focus mode](../backend/focus-mode.md).

## Agent hover controls

`components/AgentInference.tsx` opens over agent avatars and names in chat, the DM header and conversation details. Pointer hover opens a frosted transparent glass panel; clicking or keyboard focus also exposes the controls. The provider remains a fixed identity. Model cards and the reasoning meter (one segment per mode, plus a **Provider default** toggle) come from `GET /agents/{id}/models`, including the agent's custom probe catalog. Apply sends `PATCH /agents/{id}/inference`; workspace state changes only when the server's agent frame arrives. Unsupported reasoning modes show automatic control by the CLI. The full agent form shows the same modes as a segmented control with a default option and a hint naming the chosen or default mode.

## Composer (`Composer.tsx`)

- **Mentions and commands:** `@` autocompletes channel members (not shown in DMs), and `/` lists `GET /commands`; commands run on the server.
- **Attachments:** files upload as soon as they're picked, pasted or dropped, and appear as removable chips. Removing a chip deletes the unsent upload.
- **Drafts:** kept in memory per channel.
- **Keys:** Enter sends, and Shift+Enter adds a newline.

## Deliberately omitted

- Voice input (the mic button): WebView2 has no built-in speech recognition. This is frontend work, not a backend gap.
- The × that cancels a single live tool call: no backend endpoint (D6).
- Per-tool durations from Claude (D3), and "cancelled by you" wording (D5).
- Start at login, and notifications for finished or failed work: not built. The [tray icon](tray-and-notifications.md) and "needs you" notifications are.

See [open gaps](../status/open-gaps.md).

## Agents tab roster

The rows in `DetailPanel.tsx` show identity, primary, provider and status. An active row shows the server's activity summary when the agent has only one active run. The ⋯ menu holds **Runs**, **Edit agent** and **Remove**. The chevron reveals context, the last run and all-channel token use. The last-run query starts when the row expands and refetches if its run status changes. Selecting the last run opens it in Runs.

Reported plan usage stays visible in each row. The 5-hour and weekly windows include bars, percentages and reset times, with **nearly full** at 90%. The run detail view reuses the same plan usage display.

## Everything

`App.tsx` shows `features/everything/EverythingScreen.tsx` for the channel marked `everything`, and `EverythingSetup.tsx` at `#/everything` before that. The conversation state shared by both channel screens and the side panel is in `features/channel/useConversation.ts`.

## Related

- [Timeline model](timeline-model.md) — the conversation rendering rules.
- [Live state](../backend/live-state.md) — the data each screen shows.
- [Design system](design-system.md) — the visual language.
- [Open gaps](../status/open-gaps.md) — why some elements are missing.

## Artefacts

`ArtefactsTab.tsx` and `PdfArtefact.tsx` add filesystem listings, rename/delete, Markdown, isolated HTML and PDF.js previews in the right panel. Opening the tab hides the left sidebar and gives the panel half the channel's width by default. `PaneDivider.tsx` makes the line between the conversation and the panel draggable (arrow keys too; double-click resets to half), keeps both sides at least 320px, and stores the share as the window preference `lgt.artefactsShare`; live announcements reopen the active file. See [channel artefacts](../backend/artefacts.md) (`20261021-artefacts`).
- [Everything](../backend/everything.md) — the cross-channel conversation.
