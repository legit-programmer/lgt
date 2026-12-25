---
id: 20261225-tray-and-notifications
title: Tray icon and notifications
tags: [desktop, process, ui]
created: 2026-12-25
updated: 2026-12-25
related: [20261008-desktop-architecture, 20261010-desktop-daemon, 20261008-live-state, 20261008-screens, 20261008-timeline-model, 20261012-mobile-client]
summary: How the desktop app stays in the system tray after its window closes, what the tray shows, when it notifies that an agent needs the person, and what a click opens.
---

# Tray icon and notifications

> Summary: How the desktop app stays in the system tray after its window closes, what the tray shows, when it notifies that an agent needs the person, and what a click opens.

Desktop only. A phone build has no tray and no notifications.

## Who does what

- **The server** decides that an agent needs the person: `question` in its status ([live state](../backend/live-state.md)).
- **The web app** (`components/TrayHost.tsx`, `lib/attention.ts`) words it, passes it to the shell, and decides when to notify. It keeps running while the window is hidden, so the socket stays open.
- **The shell** (`src-tauri/src/tray.rs`, `notify.rs`) draws the icon and menu, hides and shows the window, and shows the notification.

| Direction | Name | Meaning |
| --- | --- | --- |
| App to shell | `update_tray` | Waiting questions and the number of working agents, when either changed |
| App to shell | `notify` | Title, text and the conversation a click opens |
| App to shell | `close_to_tray`, `show_window` | Hide or bring back the window |
| Shell to app | `tray-open` | Open this conversation; the window is already shown |
| Shell to app | `tray-quit` | Quit was picked in the tray menu |

## The tray

- **Icon:** the Lgt mark, with an amber dot while an agent needs the person. The tooltip says it in words: "Lgt: 1 needs you, 2 working".
- **Click:** opens the window. Linux trays don't report clicks, so use the menu there.
- **Menu:** up to five waiting questions, each opening its conversation at the message that asks, then **Open Lgt** and **Quit Lgt**. Quit asks first while agents are working, in the window, like the sidebar's button.

Closing the window with **Keep running in background** hides it here ([daemon lifecycle](../backend/desktop-daemon.md)). Without a tray, or before the workspace has opened, closing quits the client as before, and the daemon keeps running.

A release build is a single instance (`tauri-plugin-single-instance`): starting Lgt again shows the window that is already there, whichever workspace `LGT_CONFIG` or `LGT_BACKEND_URL` name. Development builds can run beside it.

## Notifications

- One per question, when it arrives while the window isn't in front. Questions that already waited when the window opened only show in the tray and the sidebar.
- The title says who and where ("scout needs you in #design"), the text is the question itself. A click shows the window and opens the conversation at that message.
- **Settings → Window** turns them off (`notifyNeedsYou` in `store/ui.ts`, a preference of this window). The tray stays.
- Finished and failed work doesn't notify.

`tauri-plugin-notification` doesn't report clicks on desktop, so the shell uses `tauri-winrt-notification` on Windows and `notify-rust` elsewhere. Windows only shows notifications for an app it knows: the installers register `com.lgt.desktop` on the Start menu shortcut. A build started from `target/debug` or `target/release` borrows PowerShell's identity, so its notifications carry that name.

## Reading needs the focus

A window behind others, or hidden in the tray, still counts as visible to the page. The read cursor therefore moves only while the window has the focus (`isWatching`). Otherwise an open conversation would mark a question as read before anyone saw it, and the tray would never show it.

## Not checked yet

The Windows build compiles, but the tray, the notifications and their clicks have only been tried on Linux.

## Related

- [Desktop architecture](desktop-architecture.md) — the shell, its commands and the file map.
- [Desktop daemon](../backend/desktop-daemon.md) — what closing and quitting do to the backend.
- [Live state frames](../backend/live-state.md) — the `question` behind "needs you".
- [Screens](screens.md) — Settings → Window.
- [Timeline model](timeline-model.md) — the read cursor.
- [Mobile client](mobile-client.md) — why phones have none of this.
