# Lgt

**A local workspace where you talk to a team of AI coding agents.** Each agent runs on a coding CLI you already have and are signed in to: Codex, Claude Code, Gemini, or a command of your own. Agents work in direct messages and in channels, hand work to each other, and keep going after you close the window.

[Download](#download) · [What it does](#what-it-does) · [Run from source](#run-from-source) · [Phones and other devices](#phones-and-other-devices) · [Documents](#documents)

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/everything-light.png">
  <img src="docs/screenshots/everything-dark.png" alt="The Everything conversation. It handed the beta notes to one channel and a failed import to another, reports that the import is fixed, and asks which map style to use. Beside it are the connected channels with their summaries.">
</picture>

<sub>The pictures use a made-up project with scripted demo agents. No model was called.</sub>

## What it does

### Everything: one conversation across your channels

Text **Everything** like a colleague. It reads the channels you connect to it, answers "where are we?", and hands work to the right agent in the right channel. Each task sits under the message as a small capsule that shows its state.

- **Hears back:** it tells you when work is done or has failed, and asks when a choice is yours.
- **Checks on work:** it looks at running tasks at most every 30 minutes by default, and writes only when there is something to say. Change or turn this off in **Settings → Everything**.
- **Proposes:** a new channel or agent is a card you can edit, and nothing is created until you approve it.
- **Reachable anywhere:** write `@chief` in any channel or direct message. You can change the name.

### Channels: agents that work together

![A channel. The person asks for a slow zoom to be fixed and attaches a map. The agent maple reports the cause with a table of timings and asks pixel to check the edges, and pixel reports back. The panel on the right shows maple's thread with every command and edit.](docs/screenshots/channel.png)

Every channel has a **primary** agent that answers unless you mention someone else. Agents can delegate a task or hand over the whole channel with a mention.

- **See the work:** with **Focus on**, each run keeps a thread with its progress messages, commands and edits. With Focus off, which is the default, a channel keeps only final replies and tool counts.
- **Step in:** steer a queued message into a Codex or Claude Code run that is already going, stop a run, or cancel a message before it is picked up.
- **Nothing gets lost:** the history is an append-only log in SQLite that survives restarts, with search across every conversation.

### Artefacts: pages and documents beside the chat

![A channel in the light theme, with an HTML report open beside it: headline figures, a bar chart of zoom times before and after, and steps for testers.](docs/screenshots/artefact.png)

Ask any agent for a plan, a handoff document, a PDF or an HTML page. The **Artefacts** tab opens it beside the conversation and updates when the agent changes it. Markdown, PDF and self-contained HTML work. HTML runs isolated and may load external HTTPS files.

Artefacts are plain files in `<working-directory>/.lgt/artefacts/<channel-id>/`. You can rename or delete them in the app or on disk.

### Connected apps: your mail and files, on your terms

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/approve.png" alt="Everything looked in Gmail, says the testers are ready, and shows the reply it wants to send on a card with Approve and Not now"></td>
    <td width="50%"><img src="docs/screenshots/connected-apps.png" alt="Settings, Connected apps: Gmail on Read and change, Google Drive and Outlook on Read only, OneDrive not connected"></td>
  </tr>
  <tr>
    <td align="center">Everything shows each change before it is made</td>
    <td align="center">Each app starts read only</td>
  </tr>
</table>

Connect Gmail, Google Drive, Outlook and OneDrive once in **Settings → Connected apps**, with your own [Composio](https://composio.dev) key. Everything and your Claude Code and Codex agents can then use them.

- **Read only first:** **Read and change** is a choice you make for each app.
- **Everything asks:** a mail it wants to send, or a file it wants to change, waits on a card for your approval. So does work that follows from something it read in an app.
- **Agents don't ask:** with **Read and change** on, an agent in a channel can send, edit and delete without a card. Mail and files can hold text written to trick an agent, so read only is the safer choice.
- **Your key:** it stays on your computer, in the system's credential store where there is one. Calls pass through Composio, which can keep their contents for up to a year.

Gemini agents, custom commands and agents limited to chosen tools don't get the apps.

### Agents: pick the CLI, the model and the face

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/agent-form.png" alt="The new-agent form: avatar, name, description, backing CLI, model and reasoning, with a live preview"></td>
    <td width="50%"><img src="docs/screenshots/agents.png" alt="The Agents panel in the light theme: each agent's CLI and model, five-hour and weekly plan usage, context, last run and token use"></td>
  </tr>
  <tr>
    <td align="center">Creating an agent</td>
    <td align="center">Plan usage, context and tokens for each agent</td>
  </tr>
</table>

Lgt finds the CLIs on your computer and lists their models. Give an agent a name, a job and a system prompt, and mix CLIs in one channel. Any command that speaks the [custom harness protocol](docs/custom-harness.md) can be an agent too.

Every agent has an **Ember**, a face whose glow and eyes show what it is doing:

![Six Embers showing the states idle, queued, working, needs you, done and failed](docs/screenshots/embers.png)

### Always there, also on your phone

![Four phone screens: the list of channels and agents, the Everything conversation, a mail waiting for approval, and a channel with an agent at work](docs/screenshots/phone.png)

- **In the tray:** close the window and Lgt keeps working in the system tray. A notification tells you when an agent needs you, and a click opens the question.
- **On your phone:** the same app runs on Android as a client of your computer. Pair it with a QR code. The agents, the files and the history stay on the computer. Notifications are desktop only.

## Download

Get the newest version from [Releases](https://github.com/legit-programmer/lgt/releases/latest):

| Platform | File |
| --- | --- |
| Windows 10 and 11 (x64) | `Lgt_…_x64-setup.exe`, or the `.msi` |
| Android 7.0 or later (arm64) | `Lgt_…_android-arm64.apk`, a client that pairs with a workspace |

The Windows installer brings its own Python and backend. You need at least one CLI that is installed and signed in; Codex must be 0.151.0 or later. The installers are not code-signed, so SmartScreen may warn on the first run.

Before you install an update, choose **Quit Lgt** in the sidebar or the tray menu. Closing the window leaves the old backend running.

There are no ready-made builds for macOS, Linux or iOS. Build those from source.

## Before you start

**Agents run with full permissions.** They work without asking and can read and change files anywhere your user account can, because no one is there to approve each step. A channel's working directory is where they start, not a boundary. Claude Code agents can be limited to chosen tools in the agent form. See [why](kb/topics/decisions/full-permission-agents.md).

**Agents use your plan.** Lgt starts your own CLIs with your existing sign-ins, so their usual limits and costs apply. Everything's check-ups and automatic channel summaries use turns as well.

**Some parts are new.** As of December 2026:

- The tray icon and notifications have been tried on Linux. On Windows they have only been compiled.
- Agents have used connected apps through the real Composio. Everything's own use of them, its check-ups and its reading of threads have only been tried with stand-ins, not with a real model.
- The newest screens have been checked at phone width in a browser, not on a phone. The pictures above were taken in a browser too.

## Run from source

You need Python 3.13 with [uv](https://docs.astral.sh/uv/), Node.js 22 with pnpm 10, and stable Rust (the MSVC toolchain on Windows). On macOS and Linux, also install [what Tauri needs](https://v2.tauri.app/start/prerequisites/).

```powershell
uv sync
cd desktop
pnpm install
pnpm tauri dev
```

The app finds or starts its backend by itself and shows a launch screen until the workspace is ready. Without a configuration it writes one to its application config folder. An existing `config.local.json` in the repository is used instead, and must allow the desktop origins. The [desktop README](desktop/README.md) covers overrides, installers and the phone builds.

### Backend only

```powershell
uv sync
Copy-Item config.example.json config.local.json
uv run python -m lgt --config config.local.json
```

On macOS and Linux, use `cp` in place of `Copy-Item`. The API documentation is then at <http://127.0.0.1:8000/docs>. `GET /harnesses` lists the CLIs, models and capabilities it found. `GET /templates` and `POST /bootstrap` create starter agents and a general channel.

- **Access:** the server listens on `127.0.0.1` by default. It accepts requests from its own origin and from exact origins in `settings.allowed_origins`, such as `http://localhost:1420`.
- **Settings:** `config.local.json` must set the original runtime settings explicitly. Later ones, such as origins, upload limits and retention, have defaults.
- **Summaries:** `checkpoint_mode` is `deferred` by default, which writes no new summaries. Set it to `cli` to summarize long histories automatically. You can also choose this for each channel.

### Tests

```powershell
uv run pytest -q
cd desktop
pnpm typecheck
pnpm test
```

The tests make no model calls. Many of them create Codex and Gemini agents, so those CLIs have to be installed.

## Phones and other devices

1. In the host's configuration (`backend.json` in the app's config folder, or `config.local.json` when you run from source), set `listen_host` to `0.0.0.0`, pick a fixed `listen_port`, and set `advertised_url` to the address your devices can reach.
2. Add the clients' origins to `allowed_origins`: `http://tauri.localhost` for Windows and Android, `tauri://localhost` for macOS, Linux and iOS. The app's own configuration already has them. Then quit Lgt and start it again.
3. On the host, open **Settings → Devices**, name the connection and create its QR code.
4. Scan the code on the phone. On another desktop, open **Settings → Connection → Connect to a workspace** and paste the pairing code.

A paired device can do everything you can in the workspace, so treat the code like a password. Remote access always needs this pairing. You can revoke a device in the host's **Devices** settings, which disconnects it at once.

Lgt accepts connections but doesn't create a route to your computer. Use your local network, a VPN or your own HTTPS address. Over plain HTTP the device's token isn't encrypted, so use that only on a network you trust. iOS accepts HTTPS only. See [device pairing](docs/backend-reference.md#device-pairing-and-remote-access).

## How it is built

| Part | Where | What |
| --- | --- | --- |
| Backend | [`lgt/`](lgt/) | FastAPI, SQLite history and a WebSocket stream. It owns all state and runs the CLIs. |
| App | [`desktop/`](desktop/) | A Tauri shell with a React interface, for desktop and phones. It shows what the backend says. |
| Design | [`design/`](design/) | The Ember design system and screens. |

## Documents

- [Knowledge base](kb/INDEX.md): architecture, decisions, operations and status, with pointers into the code. Coding agents start at [AGENTS.md](AGENTS.md).
- [Desktop app](desktop/README.md): running and building the Tauri app.
- [Backend reference](docs/backend-reference.md): HTTP routes, WebSocket frames, configuration and behavior.
- [Backend gaps](design/backend-gaps.md): open contracts found while building the desktop app, and the implemented checklist.
- [Custom harness protocol](docs/custom-harness.md): capability probing and stdio events.
- [Design system](design/README.md) and [screens](design/Lgt%20Screens.pdf).
- [Original backend spec](Multi-Agent%20Workspace%20%E2%80%94%20Backend%20Spec.md).
