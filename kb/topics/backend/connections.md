---
id: 20261225-connections
title: Connected apps
tags: [backend, desktop, api, security, harness]
created: 2026-12-25
updated: 2026-12-27
related: [20261008-harness-adapters, 20261010-desktop-daemon, 20261008-full-permission-agents, 20261008-gateway-http, 20261008-screens, 20261224-everything]
summary: How a person connects Gmail, Google Drive, Outlook and OneDrive once through their own Composio key, how runs reach them through a loopback MCP address, where the key lives, and what agents can and can't do with it.
---

# Connected apps

> Summary: How a person connects Gmail, Google Drive, Outlook and OneDrive once through their own Composio key, how runs reach them through a loopback MCP address, where the key lives, and what agents can and can't do with it.

The person signs in to an app once, and [Everything](everything.md) and every Claude Code and Codex agent can use it. [Composio](https://docs.composio.dev) runs the sign-ins, keeps the apps' tokens and makes the calls. Each person brings their own Composio project key (the owner's choice, 2026-12-25), because Lgt runs on each person's own computer: a shared key inside the app could be pulled out of it, and a server for one would hold everyone's mail.

## Path of a call

```
CLI ── Bearer run token ──▶ /connections/mcp on 127.0.0.1 ── x-api-key ──▶ Composio session ──▶ Gmail …
```

1. `Connections.grant` (`lgt/connections.py`) gives a run a `ConnectionAccess`: the address and a random token. `Orchestrator._execute` adds it to the `Turn` with a short prompt block, and revokes the token when the run ends.
2. The adapter hands both to the CLI as an MCP server called `connections`. The token travels in the `LGT_CONNECTIONS_TOKEN` environment variable, never in arguments, files or prompts. `NO_PROXY` gains `127.0.0.1`, so a company web proxy isn't asked for it.
   - Claude Code: `--mcp-config <log_dir>/<run_id>.mcp.json`, removed after the run. The person's own servers stay.
   - Codex: `config={"mcp_servers.connections": …}` on thread start and resume. The dotted key adds one server.
3. `Connections.forward` passes the request to the session address with the key, and streams the answer back. Only `accept`, `content-type`, `last-event-id` and `mcp-*` headers cross.

The raw session address isn't given to CLIs, because its header is the project key, which reaches every connection in the project.

## Who gets access

Nobody until an app is connected. Then every run, except:

- **Everything**, which gets [two tools of Lgt's own](#everything-in-the-apps) instead.
- **Agents with a tool allowlist.** Claude's MCP deny rule for them stays.
- **Gemini.** It reads MCP servers only from the person's own settings, the project's, or a computer-wide file. `GEMINI_CLI_SYSTEM_SETTINGS_PATH` can point elsewhere, but Gemini ignores a file that an administrator doesn't own (seen in 0.74.1). Supporting it means adding an entry to the person's own Gemini settings.
- **Custom harnesses.** Protocol v1 has no field for it.

## Everything in the apps

Everything has no shell, files or web, so it never gets Composio's own tools. For its runs `/connections/mcp` is answered by Lgt itself (`AppTools`, `lgt/app_tools.py`) with two tools:

- `find_app_tools` searches the connected apps' tools (`POST …/search`).
- `use_app_tool` runs one (`POST …/execute`), after Lgt has read what kind it is (`GET /tools/{slug}`, `Connections.tool`):
  - **A look-up** runs at once, in a second session (`_read_session`) where every app is read only, whatever the person allowed. So a tool that Lgt takes for a look-up by mistake is still refused by Composio.
  - **A change** in an app set to **Read and change** isn't run. It is written down with its exact arguments and becomes a card under the reply. In a read-only app it is refused.
  - **A tool Composio says nothing about** is tried as a look-up. If that is refused, it counts as a change.

`Everything.approve_request` runs an approved change once, in the ordinary session, and logs the outcome: `done`, `failed`, or `unknown` when no answer came or Lgt was closed meanwhile (`everything_running_changes`). It is never repeated by itself. A failure goes back to the agent, so it can say so or prepare a corrected one.

What an app returned is given to the model for that run only. The log keeps what was asked (`payload.everything.apps`), not the answer. One answer is at most 40,000 characters, and one text in it 12,000.

**Work that follows from an app waits.** A mail can try to talk the agent into something, and the agents Everything hands work to have full permissions. So once a run has looked in an app, its `delegate` and `follow_up` become cards (`held`) that show the whole briefing and start when the person presses **Start**. The same goes for the turns that continue such a run by themselves, and for one that starts from an answer the agent wrote under its own question (`Everything._from_apps`). New words from the person end it. Lgt decides this, not the prompt.

Only runs that someone waits for may open the apps (`may_use_apps`): the person's messages and results of delegated work, never a check-up. It works on Claude Code, Codex and Gemini. A custom CLI can't show that it has no tools of its own, so it gets none.

The calls in `Connections` (`find_tools`, `look_up`, `change`) are plain HTTPS requests, with no CLI or MCP in them.

## Read only first

Agents run [without approvals](../decisions/full-permission-agents.md) and mail is written by strangers, so an app starts **read only**: the session enables only tools tagged `readOnlyHint` for it, which Composio enforces on every path including MCP. **Read and change** lifts that per app. Changing it makes a new session (`_fingerprint`), and the next call of a running agent already goes there.

A session also turns off Composio's paid Instant tools, remote sandbox, raw proxy calls and connecting from inside a run.

Read only does not stop a tricked agent from using its *other* tools, such as the shell. The prompt block tells agents to treat what comes back as information, which lowers that risk and doesn't remove it.

## The key

- `lgt/keychain.py` keeps it in the system's credential store through `keyring` (Windows Credential Manager, macOS Keychain, Secret Service). Without one it uses `data_dir/composio.key`, readable by the owner only.
- It is in no database row, frame, prompt, log or API answer. `workspace_settings` holds only the random Composio user id, the session id and each app's status and access.
- It is accepted only after Composio creates a session with it, and is sent only to Composio's API origin. A session address elsewhere is refused, and redirects aren't followed.
- Setting and removing it needs the local launch token, like device administration. Paired phones can connect and disconnect apps.
- **It isn't a wall against the agents.** They run as the same OS user with full access, so one that went looking could read it. The proxy keeps it out of their way.

## Statuses

`disconnected`, `waiting` (a sign-in page is open; checked every 3 seconds for up to 10 minutes), `connected`, `expired`. `GET /connections?refresh=true` asks Composio; every change also publishes a `connections` frame.

Disconnecting deletes this workspace's accounts for that app at Composio. It doesn't revoke the grant in the person's Google or Microsoft account, because that would also end other uses of it.

## What to know about Composio

Checked in its docs on 2026-12-25:

- It keeps the arguments and results of calls for up to a year. Turning that off needs a paid plan, and for apps on Composio's own sign-in only the Enterprise plan. Settings says the first part.
- The free plan stops at 100,000 calls a month, of which 20,000 can go through Composio's own sign-in apps, which Lgt uses.
- The consent screen names Composio, not Lgt. A work Microsoft account may need its administrator's approval.

## Validation

`tests/test_connections.py` runs against `tests/fake_composio.py`. On 2026-12-25 the session settings also matched the types in Composio's Python client 2.7.0, and the real Claude Code 2.1.358 and Codex 0.180.0 listed the stand-in's tools through the proxy, with no model behind them. The owner used it with the real Composio on 2026-12-26.

Everything's side has `tests/test_everything_apps.py`. On 2026-12-27 the real Claude Code 2.1.358, Codex 0.160.1 and Gemini 0.74.1 each looked something up, prepared a change and got it approved, against stand-ins for Composio and the model. The request and answer shapes of `search`, `execute` and `tools/{slug}` come from Composio's Python client 2.7.0. **Not tried:** these three calls against the real Composio, including whether `tags` holds the hints, a tool chosen by a real model, and Windows.

## Related

- [Harness adapters](harness-adapters.md) — how each CLI is started.
- [Desktop daemon](desktop-daemon.md) — the launch token that guards the key routes.
- [Full-permission agents](../decisions/full-permission-agents.md) — why read only is the default here.
- [Gateway HTTP](gateway-http.md) — the origin policy the MCP route has an exception to.
- [Screens](../desktop/screens.md) — Settings → Connected apps.
- [Everything](everything.md) — looks things up itself and hands over bigger work.
