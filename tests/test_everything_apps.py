"""Everything in the person's connected apps: look-ups, changes that wait for a yes, and what each CLI keeps."""

import json
from contextlib import asynccontextmanager
from dataclasses import replace

import httpx
import pytest

from lgt import connections as module
from lgt.app_tools import ANSWER_CHARS, FIND, TOOL_NAMES, USE, render
from lgt.codex_adapter import CodexAppServerRunner, chat_config
from lgt.connections import MCP_PATH
from lgt.models import Agent
from lgt.streaming_adapter import CONNECTIONS_TOKEN, ClaudeRunner, GeminiRunner
from tests.support import eventually
from tests.test_codex_adapter import NS, FakeClient, FakeHandle, note
from tests.test_connections import _turn, connect, workspace
from tests.test_everything import act

MAIL = {"recipient_email": "maya@example.com", "subject": "Saturday", "body": "See you at 3."}


@pytest.fixture(autouse=True)
def quick(monkeypatch):
    monkeypatch.setattr(module, "POLL_SECONDS", 0.01)
    monkeypatch.setattr(module, "LISTEN_SECONDS", 0.05)


@asynccontextmanager
async def everything(tmp_path, *, full=(), harness="claude", fake=None, resume=False):
    async with workspace(tmp_path, fake) as ws:
        ws.orch.harness_registry.validate_agent = lambda _: None
        ws.orch.harness_registry.capabilities_for = lambda _: {}
        if not resume:
            await connect(ws)
            for service in full:
                await ws.api.patch(f"/connections/{service}", json={"access": "full"})
            for name in ("lead", "coder"):
                ws.orch.put_agent(Agent(name, name, name, "helps", harness if name == "lead" else "claude", "", "help"))
            ws.work = ws.orch.create_channel("work", agent_ids=["coder"], primary_agent_id="coder").channel_id
            await ws.orch.everything.setup("lead", [ws.work])
        ws.home = ws.orch.everything.channel().channel_id
        ws.home_runs = lambda: [run for run in ws.factory.started if run.turn.channel.channel_id == ws.home]
        yield ws


async def ask(ws, text="Did Maya reply?", **extra):
    count = len(ws.home_runs())
    await ws.orch.send_message(ws.home, text, **extra)
    await eventually(lambda: len(ws.home_runs()) > count)
    return ws.home_runs()[-1]


async def mcp(ws, run, method, **params):
    answer = await ws.api.post(MCP_PATH, headers={"Authorization": f"Bearer {run.turn.connections.token}"},
                               json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
    assert answer.status_code == 200, answer.text
    return answer.json()["result"]


async def use(ws, run, tool, **arguments):
    result = await mcp(ws, run, "tools/call", name=USE, arguments={"tool": tool, "arguments": arguments})
    return result.get("isError", False), result["content"][0]["text"]


def messages(ws):
    return [event for event in ws.store.events(ws.home) if event.kind == "message" and event.author_kind == "agent"]


def decisions(ws):
    return [event.payload["decision"] for event in ws.store.events(ws.home) if event.kind == "everything_response"]


async def reply(ws, run, text):
    count = len(messages(ws))
    run.finish(text)
    await eventually(lambda: len(messages(ws)) > count)
    return messages(ws)[-1]


async def test_everything_looks_something_up_and_the_text_stays_out_of_the_log(tmp_path):
    async with everything(tmp_path, full=["gmail"]) as ws:
        ws.fake.results["GMAIL_FETCH_EMAILS"] = {"messages": [{"text": "the secret plan"}]}
        run = await ask(ws)
        assert run.turn.chat_only and "Gmail (read and change)" in run.turn.prompt and FIND in run.turn.prompt
        assert (await mcp(ws, run, "initialize", protocolVersion="2025-06-18"))["protocolVersion"] == "2025-06-18"
        assert tuple(tool["name"] for tool in (await mcp(ws, run, "tools/list"))["tools"]) == TOOL_NAMES
        assert (await ws.api.get(MCP_PATH, headers={"Authorization": f"Bearer {run.turn.connections.token}"})).status_code == 405

        found = json.loads((await mcp(ws, run, "tools/call", name=FIND, arguments={"task": "mail"}))["content"][0]["text"])
        assert {item["tool"] for item in found} == {"GMAIL_FETCH_EMAILS", "GMAIL_SEND_EMAIL", "GMAIL_DELETE_MESSAGE", "GMAIL_MYSTERY"}
        assert all("properties" in item["arguments"] for item in found)
        assert ws.orch.everything.state()["activity"] == {"phase": "looking", "channel_name": None}

        failed, text = await use(ws, run, "GMAIL_FETCH_EMAILS", query="from:maya")
        assert not failed and "the secret plan" in text
        assert ws.orch.everything.state()["activity"] == {"phase": "looking", "channel_name": "Gmail"}
        # Looked up in the session that can't change anything, though agents may change Gmail.
        assert ws.fake.executed[-1]["session"] == ws.links._read_session["id"] != ws.links._session["id"]
        assert all(item == {"tags": {"enable": ["readOnlyHint"]}}
                   for item in ws.fake.sessions[ws.links._read_session["id"]]["tools"].values())

        said = await reply(ws, run, "Yes, on Tuesday.")
        assert said.payload["everything"]["apps"] == [{"app": "gmail", "app_name": "Gmail", "action": "Fetch emails",
                                                       "arguments": {"query": "from:maya"}}]
        assert "the secret plan" not in "\n".join(ws.store.conn.iterdump())
        await eventually(lambda: not ws.links._chats and not ws.links._tokens)
        assert "looked in Gmail" in (await ask(ws, "Thanks")).turn.prompt


async def test_a_change_happens_once_and_only_after_the_person_approves_it(tmp_path):
    async with everything(tmp_path, full=["gmail"]) as ws:
        run = await ask(ws, "Tell Maya see you at 3")
        for _ in range(2):
            failed, text = await use(ws, run, "GMAIL_SEND_EMAIL", **MAIL)
            assert not failed and text.startswith("Not done")
        said = await reply(ws, run, "Ready for you.")
        change, = said.payload["everything"]["changes"]
        assert change["arguments"] == MAIL and change["action"] == "Send email" and not change["deletes"]
        assert ws.orch.everything.asks(said) == "Ready for you." and not ws.fake.executed

        path = f"/everything/messages/{said.seq}/requests/{change['request_id']}"
        assert (await ws.api.post(f"/everything/messages/{said.seq}/requests/nope/approve")).status_code == 404
        assert (await ws.api.post(f"{path}/approve")).status_code == 201
        assert (await ws.api.post(f"{path}/approve")).status_code == 400
        await eventually(lambda: decisions(ws) == ["approved", "done"])
        sent, = ws.fake.executed
        assert (sent["tool_slug"], sent["arguments"], sent["session"]) == ("GMAIL_SEND_EMAIL", MAIL, ws.links._session["id"])
        assert ws.orch.everything._running_changes() == []


async def test_a_declined_change_never_happens(tmp_path):
    async with everything(tmp_path, full=["gmail"]) as ws:
        run = await ask(ws)
        await use(ws, run, "GMAIL_DELETE_MESSAGE", message_id="m1")
        said = await reply(ws, run, "")
        change, = said.payload["everything"]["changes"]
        assert change["deletes"] and said.payload["text"] == "This is ready for you to approve."
        path = f"/everything/messages/{said.seq}/requests/{change['request_id']}"
        assert (await ws.api.post(f"{path}/decline")).status_code == 201
        assert (await ws.api.post(f"{path}/approve")).status_code == 400
        assert decisions(ws) == ["declined"] and not ws.fake.executed


async def test_read_only_apps_cannot_be_changed(tmp_path):
    async with everything(tmp_path) as ws:
        run = await ask(ws)
        failed, text = await use(ws, run, "GMAIL_SEND_EMAIL", **MAIL)
        assert failed and "read only" in text
        # Composio decides about a tool it says nothing about, in the session that only reads.
        failed, text = await use(ws, run, "GMAIL_MYSTERY")
        assert failed and "not enabled for this session" in text
        for tool in ("SLACK_SEND_MESSAGE", "OUTLOOK_LIST_EVENTS", "../connected_accounts", "GMAIL_NOPE"):
            assert (await use(ws, run, tool))[0]
        assert not ws.fake.executed
        assert "changes" not in (await reply(ws, run, "I can't.")).payload["everything"]


async def test_access_taken_away_before_the_press_stops_the_change(tmp_path):
    async with everything(tmp_path, full=["gmail"]) as ws:
        run = await ask(ws)
        await use(ws, run, "GMAIL_SEND_EMAIL", **MAIL)
        said = await reply(ws, run, "Ready.")
        await ws.api.patch("/connections/gmail", json={"access": "read"})
        await ws.orch.everything.approve_request(said.seq, said.payload["everything"]["changes"][0]["request_id"])
        await eventually(lambda: decisions(ws) == ["approved", "failed"])
        assert not ws.fake.executed
        # The agent hears of it, so the person isn't left with a card that only says it failed.
        await eventually(lambda: len(ws.home_runs()) == 2)
        assert "read only now" in ws.home_runs()[-1].turn.prompt


@pytest.mark.parametrize("result, decision", [
    ({"error": "No such address", "data": {}}, "failed"), ({"result_type": "blocked", "message": "policy"}, "failed"),
    (httpx.ReadTimeout("slow"), "unknown")])
async def test_the_outcome_of_a_change_is_told_as_it_is(tmp_path, result, decision):
    async with everything(tmp_path, full=["gmail"]) as ws:
        ws.fake.results["GMAIL_SEND_EMAIL"] = result
        run = await ask(ws)
        await use(ws, run, "GMAIL_SEND_EMAIL", **MAIL)
        said = await reply(ws, run, "Ready.")
        await ws.orch.everything.approve_request(said.seq, said.payload["everything"]["changes"][0]["request_id"])
        await eventually(lambda: decisions(ws) == ["approved", decision])
        # Never tried again by itself, above all not when it may have worked.
        assert len(ws.fake.executed) == 1


async def test_a_change_cut_off_by_a_restart_is_reported_as_unknown(tmp_path):
    async with everything(tmp_path, full=["gmail"]) as ws:
        run = await ask(ws)
        await use(ws, run, "GMAIL_SEND_EMAIL", **MAIL)
        said = await reply(ws, run, "Ready.")
        ws.orch.everything._running_changes([{"seq": said.seq, "request_id": said.payload["everything"]["changes"][0]["request_id"]}])
        fake = ws.fake
    async with everything(tmp_path, fake=fake, resume=True) as ws:
        await eventually(lambda: decisions(ws) == ["unknown"])
        assert not fake.executed and ws.orch.everything._running_changes() == []


async def test_work_that_follows_from_a_look_up_waits_for_the_person(tmp_path):
    async with everything(tmp_path) as ws:
        run = await ask(ws, "Fix what Maya lists in the mail")
        await use(ws, run, "GMAIL_FETCH_EMAILS", query="maya")
        work = {"type": "delegate", "channel": ws.work, "title": "Fix the list", "prompt": "Fix these.", "check_after": 10}
        said = await reply(ws, run, act("Ready to start.", work))
        held, = said.payload["everything"]["held"]
        assert (held["prompt"], held["channel_name"]) == ("Fix these.", "work") and "tasks" not in said.payload["everything"]
        assert len(ws.factory.started) == 1 and not ws.store.everything_tasks()

        path = f"/everything/messages/{said.seq}/requests/{held['request_id']}"
        assert (await ws.api.post(f"{path}/approve")).status_code == 201
        await eventually(lambda: len(ws.factory.started) == 2)
        task, = ws.store.everything_tasks()
        assert (task["title"], task["source_seq"], task["prompt"]) == ("Fix the list", said.seq, "Fix these.")
        assert len(ws.store.everything_checks()) == 1
        assert (await ws.api.post(f"{path}/approve")).status_code == 400


async def test_an_answer_the_agent_wrote_does_not_lift_the_wait_but_the_persons_words_do(tmp_path):
    async with everything(tmp_path) as ws:
        work = {"type": "delegate", "channel": ws.work, "title": "Fix it", "prompt": "Fix."}
        run = await ask(ws)
        await use(ws, run, "GMAIL_FETCH_EMAILS", query="maya")
        said = await reply(ws, run, act("", {"type": "ask", "question": "Go on?", "options": ["Yes", "No"]}))
        run = await ask(ws, "Yes", answers_seq=said.seq)
        said = await reply(ws, run, act("Ready.", work))
        assert "held" in said.payload["everything"] and not ws.store.everything_tasks()
        run = await ask(ws, "Just have work fix it")
        await reply(ws, run, act("Passed on.", work))
        await eventually(lambda: ws.store.everything_tasks())


async def test_the_wait_goes_on_through_the_agents_own_next_turn(tmp_path):
    async with everything(tmp_path) as ws:
        run = await ask(ws)
        await use(ws, run, "GMAIL_FETCH_EMAILS", query="maya")
        run.finish(act("", {"type": "read", "channel": ws.work}))
        await eventually(lambda: len(ws.home_runs()) == 2)
        run = ws.home_runs()[-1]
        assert run.turn.connections is not None
        said = await reply(ws, run, act("Ready.", {"type": "delegate", "channel": ws.work, "title": "Fix", "prompt": "Fix."}))
        assert "held" in said.payload["everything"]


async def test_a_look_of_its_own_cannot_open_the_apps(tmp_path):
    async with everything(tmp_path) as ws:
        await ws.orch.everything.notify({"type": "check_up", "text": "you wanted to look", "looks": []}, hop=0)
        await eventually(lambda: ws.home_runs())
        turn = ws.home_runs()[-1].turn
        assert turn.connections is None and "lgt_connections" not in turn.prompt


async def test_a_custom_cli_gets_no_apps_in_everything(tmp_path):
    async with everything(tmp_path, harness="custom") as ws:
        assert (await ask(ws)).turn.connections is None


async def test_a_session_that_is_gone_is_replaced_but_a_missing_thing_is_not_retried(tmp_path):
    async with everything(tmp_path) as ws:
        run = await ask(ws)
        await use(ws, run, "GMAIL_FETCH_EMAILS")
        first = ws.links._read_session["id"]
        del ws.fake.sessions[first]
        assert not (await use(ws, run, "GMAIL_FETCH_EMAILS"))[0]
        assert ws.links._read_session["id"] != first and len(ws.fake.executed) == 2


async def test_other_messages_to_the_app_server_are_harmless(tmp_path):
    async with everything(tmp_path) as ws:
        run = await ask(ws)
        headers = {"Authorization": f"Bearer {run.turn.connections.token}"}
        send = lambda body: ws.api.post(MCP_PATH, content=body, headers=headers)  # noqa: E731
        assert (await send('{"jsonrpc":"2.0","method":"notifications/initialized"}')).status_code == 202
        for body in ("nope", "[]", '{"jsonrpc":"2.0","id":1,"method":"resources/list"}'):
            assert "error" in (await send(body)).json()
        assert (await mcp(ws, run, "tools/call", name="bash", arguments={}))["isError"]
        assert (await mcp(ws, run, "tools/call", name=USE, arguments={"tool": "GMAIL_FETCH_EMAILS", "arguments": "no"}))["isError"]
        assert not ws.fake.mcp_requests


def test_long_answers_are_cut():
    text = render({"mails": [{"body": "x" * 50_000}, {"body": "short"}]})
    assert "more characters]" in text and '"short"' in text and len(text) < 13_000
    assert len(render(["y" * 9000] * 9)) < ANSWER_CHARS + 200


def _chat(tmp_path, harness, connected=True):
    turn = _turn(tmp_path, harness)
    return replace(turn, chat_only=True, connections=turn.connections if connected else None)


OPTIONS = {"tool_output_cap": 100, "line_limit": 1000, "cancel_grace_seconds": .1}


def test_claude_keeps_only_the_app_tools_in_everything(tmp_path):
    runner = ClaudeRunner(("claude",), log_dir=tmp_path, **OPTIONS)
    turn = _chat(tmp_path, "claude")
    runner._write_connections(turn)
    argv = runner.argv(turn)
    assert argv[argv.index("--tools") + 1] == "" and "--strict-mcp-config" in argv
    assert argv[argv.index("--allowedTools") + 1] == "mcp__connections" and "--disallowedTools" not in argv
    assert argv[argv.index("--permission-mode") + 1] == "dontAsk"


def test_gemini_keeps_only_the_app_tools_in_everything(tmp_path):
    runner = GeminiRunner(("gemini",), log_dir=tmp_path, **OPTIONS)
    path = tmp_path / ".gemini" / "settings.json"
    turn = _chat(tmp_path, "gemini")
    runner._write_connections(turn)
    settings = json.loads(path.read_text())
    assert settings["tools"]["core"] == ["mcp_connections_find_app_tools", "mcp_connections_use_app_tool"]
    assert "secret-token" not in path.read_text()
    env = runner.env(turn)
    assert env["GEMINI_CLI_TRUST_WORKSPACE"] == "true" and env[CONNECTIONS_TOKEN] == "secret-token"
    turn = _chat(tmp_path, "gemini", connected=False)
    runner._write_connections(turn)
    assert json.loads(path.read_text()) == {"tools": {"core": []}, "mcp": {"allowed": ["connections"]}}
    assert CONNECTIONS_TOKEN not in runner.env(turn)
    # An ordinary agent's folder and environment stay as they are.
    path.unlink()
    runner._write_connections(_turn(tmp_path, "gemini"))
    assert not path.exists() and runner.env(_turn(tmp_path, "gemini")) is None


async def test_codex_loses_its_own_tools_in_everything(tmp_path, monkeypatch):
    monkeypatch.setenv("CODEX_HOME", str(tmp_path))
    (tmp_path / "config.toml").write_text('[mcp_servers.mine]\ncommand = "x"\n[mcp_servers.other]\nurl = "http://x"\n')
    client = FakeClient(FakeHandle([note("turn/completed", turn=NS(id="t", status="completed"))]))
    runner = CodexAppServerRunner(log_dir=tmp_path, launch_args_override=("codex",), client_factory=lambda _: client, **OPTIONS)
    assert [event async for event in runner.start(_chat(tmp_path, "codex"))][-1].data["ok"]
    config = client.call[1]["config"]
    assert config["features.shell_tool"] is config["features.plugins"] is config["features.view_image"] is False
    assert config["web_search"] == "disabled"
    assert config["mcp_servers.mine.enabled"] is config["mcp_servers.other.enabled"] is False
    assert config["mcp_servers.connections"]["default_tools_approval_mode"] == "approve"
    monkeypatch.setenv("CODEX_HOME", str(tmp_path / "nowhere"))
    assert not any(name.startswith("mcp_servers") for name in chat_config())
