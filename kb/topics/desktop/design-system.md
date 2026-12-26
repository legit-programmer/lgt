---
id: 20261008-design-system
title: Ember design system
tags: [desktop, design]
created: 2026-10-08
updated: 2026-12-26
related: [20261008-screens, 20261008-desktop-architecture]
summary: The Ember rules from design/README.md and how they are implemented in tokens.css, components.css and app.css, including agent hues, status glyphs and glass usage.
---

# Ember design system

> Summary: The Ember rules from design/README.md and how they are implemented in tokens.css, components.css and app.css, including agent hues, status glyphs and glass usage.

## Sources

- `design/README.md` is the rulebook, and `design/Lgt Screens.pdf` holds the five reference screens.
- The README refers to `tokens.css` and `components/bundle.css`, but those files were never provided. The desktop versions were derived from the README and the screens:
  - `desktop/src/styles/tokens.css` defines every token for `data-theme="dark"`, the default, and `"light"`.
  - `desktop/src/styles/components.css` implements the `fv-` classes.
  - `desktop/src/styles/app.css` holds the layout and screen-specific styles.

## Rules to keep

- **One accent.** Amber `--accent` means "act here": primary buttons, Send, unread dots, the caret. It marks no status except "needs you", and is never an agent colour.
- **Status is never colour alone.** It always pairs a glyph, a word and a colour:
  - a hollow ring for idle;
  - a three-dot triangle for working, with a static working-coloured label;
  - a filled square for failed;
  - a clock for queued;
  - a check for done;
  - an amber disc for "needs you", the one status in the accent, because it asks the person to act.
  - These live in `components/Status.tsx`.
- **Agents are coals and people are circles** (`fv-avatar--agent`, `fv-avatar--person`). An agent that no longer exists falls back to a rounded square with an initial.
- **Your messages (owner choice, 2026-12-25):** the `--chat-me` bubble, with no outline, in channels, DMs and Everything alike. It replaces the faint fill of 2026-10-15, which almost vanished on the black ground. Queued messages keep their dashed queued style.
- **Your messages sit on the right (owner request, 2026-10-26):** `.fv-msg--human` mirrors the row: avatar on the far right, name beside it, the bubble flush right at its fitted width, attachments right-aligned and the Reply toolbar in the gutter to the bubble's left. Agent messages stay on the left.
- **Reply on hover:** Reply and Save are two icons in a row beside a message, the same in Everything. They show on hover, focus or a text selection (`.fv-reply-actions`), so a long conversation isn't striped with identical buttons. Touch screens keep them in the flow, with words.
- **Agent avatars are Embers (owner choice, 2026-12-25):** dark coals with lit eyes, drawn as SVG by `components/Ember.tsx` from the stored seed. They replace DiceBear Critters, which looked foreign to the app.
  - **Identity:** `lib/ember.ts` turns a seed into one of eight bodies, five eye shapes and their placement; the hue lights it. Backend and desktop share the body hash (`avatar_shape` in `lgt/models.py`, `shapeOf` in `lib/ember.ts`), so new agents get a body their teammates don't have. A test on each side pins the same pairs.
  - **State:** pass `state` to `AgentAvatar` only where the avatar stands for the agent now (sidebar, DM header, live message, channel's agent list), always beside a `StatusBadge`. The face then shows heat and eyes: idle glows low, working is hot and reads, needs you widens its eyes and hops, failed goes cold and grey with shut eyes, done smiles. Without `state` it rests and never moves, as in old messages and menus.
  - **Colours:** the `--coal-*` and `--glow-*` tokens are the same in both themes.
- **Provider logos:** `components/ProviderLogo.tsx` uses locally bundled Claude, Gemini and Codex artwork in CLI selection, onboarding, previews and conversation metadata. Codex follows the text colour; Claude and Gemini retain their brand colours. Custom or unknown harnesses use the terminal glyph. Asset sources and licensing live in `desktop/src/assets/providers/README.md`. Agent avatars remain independent of provider identity.
- **App logos:** Settings → Connected apps shows the current Gmail, Google Drive, Outlook and OneDrive logos in their own colours, bundled in `desktop/src/assets/apps/`. Its README says where each came from and how it was checked. An app without a bundled logo gets a neutral glyph.
- **Agent hue:** the server assigns a `hue` from 0 to 7, mapped to `--agent-violet … --agent-sand` by `lib/agents.ts#hueVar`. Components read it through `--h`.
- **Glass:**
  - **The conversation has no pane box (owner request, 2026-10-15).** `.fv-pane-glass.conversation` drops the background, border, radius and margin, so the timeline sits straight on the window ground; it keeps `fv-pane-glass` for the pane-scoped well and line tokens. The timeline fades out at its top edge (`mask-image`) and its scrollbar shows only on hover or focus. Form, settings and onboarding screens follow since 2026-12-25 (owner choice), so every page has one frame; with window glass on they keep the denser `--window-glass-pane` fill.
  - **The composer is frosted glass over the timeline (owner request, 2026-10-09).** It floats absolutely at the bottom of the pane with `backdrop-filter: blur(var(--blur-composer))` (12px), so scrolled messages show through it, blurred. The timeline reserves its live height through `--composer-h`.
  - Overlays (`fv-glass`: menus, dialogs, palette, toasts) are glass. Toasts stack above the composer: `useConversation` publishes its height on the root as `--toast-lift`.
  - The sidebar and detail panel are solid, unless window glass is on.
  - **Window ground (owner override, 2026-10-09):** pitch black (`--surface-0: #000000` in dark), with no backdrop glows. `fv-backdrop` is a flat `--surface-0`, and the `--backdrop-*` tokens are gone.
  - **Window glass (owner request, 2026-10-15; Windows shell only).** `tauri.windows.conf.json` makes the window transparent with Acrylic, and `lib/windowGlass.ts` applies or clears the effect from the `frosted` preference in `store/ui.ts` (local storage `lgt.surface`, default frosted). With `data-window-glass="on"`, the body clears and the surfaces use two levels: `fv-backdrop` takes `--window-glass-chrome`, which the sidebar, top bar, detail panel, gutters and the paneless conversation all share, and form and onboarding panes take the denser `--window-glass-pane` (a neutral dark, so a cool wallpaper never turns it brown). Phone drawers fall back to `--glass-overlay`. Light uses a heavier Acrylic tint (alpha 200) and a heavy chrome tint, because a light sheet over a dark wallpaper otherwise takes the wallpaper's colour and the dark top-bar ink loses contrast. The toggle is **Frosted window** in the channel's top-right menu, under the handoff toggle, and in the command palette. Browsers, mobile, macOS and Linux never show it.
  - **Glass is cheap; repaints are not.** Measured 2026-10-15 with Windows GPU counters while an agent worked: glass at idle cost Lgt about 1% GPU. The animated text shimmer and the smoothly fading working dots repainted every frame, which made Windows recomposite the Acrylic each time (Lgt 21%, and 30% even opaque). The shimmer is now static and the dots step (`steps(2, jump-none)`), bringing glass to about 4%. Keep continuous, per-frame animations off the window. An earlier attempt (`8b592f5`, `b62515b`, reverted 2026-10-09) blamed the blur itself.
- **Top bar:** a 44px row (`--size-topbar`, two rows for conversations at viewport widths up to 600px in the review prototype) that is both title bar and app chrome, replacing the grey native frame on Windows and the old in-pane headers. The lead zone continues the sidebar column's `--surface-1`, and the rest sits on the window ground. Beside the channel name only the primary indicator is a pill; the agent count and cwd are plain grey `topbar-quiet` text. A hairline divider (`.titlebar-controls::before`) separates the app's actions from the caption buttons. Caption buttons are 46px wide, as Windows users expect; close hovers to `--failed` with `--on-failed`.
- **Controls:** every control is a pill at `--size-control` (34px) with a gradient, a top sheen and a shadow. A button right after an input takes the input's height, `--size-field` (42px). A disabled primary button is grey: amber means "act here", and it can't. Header toggles that are on, Focus included, use a quiet tint of the text colour, which shows in both themes. Tool rows are compact at `--size-tool-row`.
- **Dropdowns (owner request, 2026-12-25):** never use a native `<select>`, whose list ignores the theme. `components/Select.tsx` has two: `Select` holds one choice and is shaped like an input (`.fv-select`), and `AddMenu` is a button that adds a listed thing. Both open the app's own glass menu, which starts at the current choice, marks it with a check, stays inside the window and scrolls when long. `agentOption` gives an agent its avatar, CLI and model. On phones the rows are 44px.
- **One wording:** `runState` in `components/Status.tsx` gives a run its glyph and word (working, queued, done, failed, stopped), and `cliState` and `cliTitle` in `lib/agents.ts` say how a CLI stands (Ready, Not installed, Sign in, Needs a check) and name it ("Claude · Sonnet"). Everything signs as Everything on every screen (`authorName`); its alias is only for calling it. A page has its title in the top bar, without an icon, and section titles use `--type-title`.
- **Code in messages:** a block scrolls sideways and has Copy (`components/Markdown.tsx`), always visible on touch screens.
- **Type:** Figtree for prose and UI, IBM Plex Mono for anything machine-owned (paths, tools, agent names, numbers). Section labels and UI copy use sentence case.
- **Sidebar selection:** the selected row uses `--surface-4` and a bold `--text-1` label. Keyboard focus has its own `--focus` outline. The phone drawer uses the same selected row treatment.
- **Motion:** only the stepped working dots, the caret and the faces of agents with a state move, and all stop under `prefers-reduced-motion`, where the faces keep their poses. Face loops use `step-end`: they hold a pose and jump. Measured in headless Chromium with one agent working, one needing you and the rest at rest, that draws about 9 frames a second against 5 for the dots alone; the same loops eased draw 60. Don't add animations that repaint every frame; see the window glass note above.
- **Launch overlay (owner request, 2026-10-10):** `StartupOverlay` covers an abstract workspace silhouette with CSS frost while daemon discovery and workspace loading are pending. A plain centered card holds the Lgt mark on a raised button tile, the title, a caption and a thin indeterminate progress bar (restyled 2026-10-14 to drop the orbiting emblem, overline and pulse dots). The bar uses the working colour, stops motion under `prefers-reduced-motion`, and leaves the top bar available. It does not enable OS window transparency.
- **Agent hover panel:** `components/AgentInference.css` uses `--glass-composer` with `--glass-line`, `--blur-overlay` and `--shadow-overlay` for frosted transparent glass in both themes. Models are selectable cards with a check, and reasoning is a segmented meter whose labels sit under their own segments; amber marks the selection, as everywhere. Only the provider tile takes the agent's hue. Provider identity remains fixed, and mode descriptions come from the backend.
- **No emoji anywhere.**

## Related

- [Screens](screens.md) — where each component is used.
- [Desktop architecture](desktop-architecture.md) — styles in the file map.
