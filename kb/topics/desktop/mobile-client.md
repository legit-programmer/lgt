---
id: 20261012-mobile-client
title: Mobile client (Android and iOS)
tags: [desktop, ui, security]
created: 2026-10-12
updated: 2026-12-25
related: [20261012-device-pairing, 20261008-desktop-architecture, 20261008-origins-and-media, 20261008-design-system, 20261008-client-state, 20261220-releases, 20261224-everything, 20261225-tray-and-notifications]
summary: How the same Tauri app builds for Android and iOS as a paired-only client - compiled-out daemon, pairing boot, QR scanning, phone layout, back button, and mobile file saving.
---

# Mobile client (Android and iOS)

> Summary: How the same Tauri app builds for Android and iOS as a paired-only client - compiled-out daemon, pairing boot, QR scanning, phone layout, back button, and mobile file saving.

A phone never hosts a workspace. The mobile build is the desktop UI talking to a paired host over the existing [device pairing](../backend/device-pairing.md) contract: Bearer HTTP, the token in the first WebSocket frame, and the versioned QR payload. No backend change is involved.

## Shell (`desktop/src-tauri`)

- `src/lib.rs` compiles `daemon.rs`, `tray.rs`, `notify.rs` and their commands under `cfg(desktop)` only. Mobile registers the dialog, opener, `barcode-scanner` and `fs` plugins. `Cargo.toml` makes `reqwest`, `url`, `libc`, the single-instance plugin and the notification crates desktop-only and the two mobile plugins mobile-only.
- `capabilities/default.json` is limited to desktop platforms (window controls, folder dialog). `capabilities/mobile.json` grants scanning, `dialog:allow-save`, `fs:allow-write-file` and `fs:allow-exists` scoped to `$DOCUMENT`, URL opening, and `core:app:allow-exit` for the Android back button.
- `gen/android` is the committed output of `pnpm tauri android init`, with launcher icons from `tauri icon`. Debug and release builds both allow cleartext HTTP, so a phone can pair over the local network (`app/build.gradle.kts`). `gen/apple` must be generated on macOS with `pnpm tauri ios init`. `Info.ios.plist` is merged into it: the camera usage text, and Files-app visibility for saved attachments. `icons/ios` holds the generated app icons.

## Frontend

- **Platform.** `lib/platform.ts` reads `TAURI_ENV_PLATFORM` (already in Vite's `envPrefix`) at build time: `isMobile`, `isAndroid`, `isIos`. `useCompactLayout()` tracks the 760px phone breakpoint.
- **Boot.** In `api/client.ts`, `resolveBackendUrl()` still prefers a stored pairing. On mobile without one it throws `PairingRequiredError` and never invokes a daemon command. `App.tsx` renders **Pair with your workspace** for that state instead of the unreachable screen.
- **Pairing.** On mobile, `features/settings/ConnectionDialog.tsx` shows **Scan QR code**. `lib/scan.ts` runs the barcode scanner with `windowed: true`: the camera sits behind a transparent webview, `html.is-scanning` hides the page, and `components/ScanOverlay.tsx` draws the frame and Cancel. The scanned text goes through the same `savePairedConnection` verification as a pasted code. **Use local workspace** becomes **Disconnect**.
- **Chrome.** `TopBar.tsx` skips window APIs and drag regions on mobile. At phone width it drops Forward and the "new" menu (the sidebar's section buttons cover it), and drops Back on Android, whose back gesture replaces it. The sidebar's Quit button is hidden: mobile apps don't quit themselves.
- **Panel gestures.** On phone-width touch screens (`useTouchPanels()`, `(max-width: 760px) and (pointer: coarse)`), `lib/gestures.ts` supplements the sidebar and details buttons. Swiping right opens the sidebar, or closes the detail panel when it is open. Swiping left opens the detail panel (channels only), or closes the sidebar. A swipe must cover 60px within 600ms and be mostly horizontal. Swipes are ignored in fields, horizontal scrollers, open dialogs, menus, while scanning, and when they selected text. `overscroll-behavior-x: none` keeps browsers from turning them into history navigation. Panels slide in from their side, without motion under reduced-motion settings. Both buttons also work with a mouse or keyboard.
- **Android back.** `useAndroidBackButton` in `App.tsx` closes the innermost layer: an active scan, an open Radix dialog or menu (by dispatching Escape), the phone drawer or panel. Then it walks view history, and exits from the first view.
- **Layout.** At 760px or less (`app.css`, "Phone layout"), the sidebar is a drawer over a scrim, the detail panel is a full-width sheet, and the panes lose their margins. The sidebar button stays available above the scrim. While the drawer is open, it and the sidebar button receive focus. Switching between the drawer and details closes the previous overlay. `App.tsx` closes both on every navigation without changing the stored sidebar preference (`ui.setSidebarOpen`). The top bar hides descriptive chips. `.app-shell` uses `100dvh` and safe-area padding (`viewport-fit=cover`). Inputs, text areas and selects are 16px to stop iOS focus zoom, and hover-revealed buttons are always visible on touch screens. The agent form's paired fields, the CLI cards (agent form and Settings → Checkpoints) and the onboarding templates stack into one column; onboarding CLI rows put the path under the name. Settings sections wrap instead of scrolling sideways, so Connection stays reachable. `.app-shell` uses `overflow: clip`, because the in-flow artefacts sheet slides in from off-screen and mobile browsers otherwise widen the layout viewport and leave the app zoomed out. Keyboard hints (`.fv-kbd`) are hidden on coarse-pointer screens.
- **Shared fixes.** Markdown tables in messages scroll sideways instead of breaking words mid-letter, and the composer's slash and mention menu has a solid fill: the composer's own backdrop filter left its blur with nothing to blur, so the timeline showed through.
- **One-time recipient.** The regular-channel composer shows the selected **Send once to** recipient above the text area. At phone width the Radix menu opens from the composer with 44px touch targets. It fits the available viewport and follows the existing Escape and Android back handling for menus.
- **Paths.** `lib/folder.ts` asks for host paths with `components/PathPrompt.tsx`, an app dialog, instead of `window.prompt`, which mobile webviews don't reliably support. Remote desktops and browsers use it too.
- **Saving attachments.** Mobile webviews ignore `<a download>`. `lib/media.ts` saves through the system picker on Android (`dialog.save` and `fs.writeFile`). On iOS it writes to the app's Documents folder, shown in Files under Lgt, with numbered names for repeats and an info toast. On iOS the plugin's save dialog only exports an empty placeholder.

## Host configuration

- The workspace's `allowed_origins` must include the mobile webview origins: `http://tauri.localhost` on Android, `tauri://localhost` on iOS. See [origins](origins-and-media.md).
- **Local network.** Set `listen_host` to `0.0.0.0` and `advertised_url` to `http://<LAN IP>:<port>`, and the Android app pairs over Wi-Fi. Plain HTTP sends the bearer token unencrypted, so anyone on the same network can capture it. Android can't limit cleartext to private addresses. Prefer an HTTPS `advertised_url` (for example Tailscale HTTPS) on networks you don't trust. iOS App Transport Security blocks plain HTTP, and LAN access triggers the local network prompt.

## Validation

`App.test.tsx` covers the pairing screen. `gestures.test.ts` covers swipe recognition, the panel each swipe changes, and ignored targets. `client.test.ts` covers mobile boot without daemon discovery. `media.test.ts` covers safe and de-duplicated filenames. `PathPrompt.test.tsx` covers the path dialog. `pnpm tauri android build --debug --apk` builds the Android client. iOS builds need macOS and Xcode.

## Everything on phones

The side channel and the settings panel use the normal `.detail` sheet, so the swipe and Android Back rules apply unchanged. Its header has three actions and keeps one row. Bubble actions open on tap.

## Related

- [Device pairing](../backend/device-pairing.md) — the credential and QR contract the phone uses.
- [Desktop architecture](desktop-architecture.md) — the shared shell and boot sequence.
- [Origins and media](origins-and-media.md) — webview origins and blob media.
- [Design system](design-system.md) — tokens used by the phone layout and scanner overlay.
- [Client state](client-state.md) — the UI store's sidebar and panel state.
- [Releases](../operations/releases.md) — how the APK is built, versioned and signed.
- [Everything](../backend/everything.md) — the cross-channel conversation.
