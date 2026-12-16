from __future__ import annotations

from fastapi.testclient import TestClient

from lgt.daemon import DaemonState
from lgt.gateway import create_app
from lgt.models import Agent, Channel
from lgt.orchestrator import Orchestrator
from tests.support import ControlledFactory, settings
from tests.test_devices import bearer, pair
from tests.test_gateway import ThreadSafeStore


def workspace(root):
    store = ThreadSafeStore(root / "saved.db")
    store.default_checkpoint_mode = "deferred"
    config = settings(root / "data", listen_host="0.0.0.0",
                      advertised_url="http://127.0.0.1:8310")
    factory = ControlledFactory()
    orch = Orchestrator(store, config, factory, lambda *args: True, human_id="local")
    daemon = DaemonState(root)
    app = create_app(orch, daemon=daemon)

    async def transport(scope, receive, send):
        if scope["type"] in {"http", "websocket"}:
            scope = dict(scope)
            headers = dict(scope["headers"])
            scope["client"] = (headers.get(b"x-test-peer", b"127.0.0.1").decode(), 42000)
            if scope["type"] == "websocket":
                scope["headers"] = [(k, v) for k, v in scope["headers"] if k != b"host"] + [(b"host", b"127.0.0.1")]
        await app(scope, receive, send)
    return store, orch, factory, daemon, transport


def saved_frame(ws):
    while True:
        frame = ws.receive_json()
        if frame["type"] == "saved_messages":
            return frame["items"]


def test_saved_messages_share_owner_state_and_survive_restart(tmp_path):
    store, orch, factory, daemon, app = workspace(tmp_path)
    orch.put_agent(Agent("a", "builder", "Builder", "", "codex", "", "help"))
    cid = orch.create_channel("Workshop", agent_ids=["a"], primary_agent_id="a").channel_id
    dm = store.get_agent("a").dm_channel_id
    human = store.append_event(cid, "message", "human", "local", {"text": "original"})
    question = store.append_event(dm, "message", "human", "local", {"text": "question"})
    agent = store.append_event(dm, "message", "agent", "a", {"text": "agent answer"}, chain_id=question.chain_id)
    tool = store.append_event(cid, "tool_call", "agent", "a", {"name": "Read"}, chain_id=human.chain_id)
    head = store.event_head()
    channel = store.get_channel(cid)
    with TestClient(app, base_url="http://127.0.0.1") as client:
        local = bearer(daemon.token)
        first = pair(client, daemon, "Phone")["pairing"]["token"]
        second = pair(client, daemon, "Tablet")["pairing"]["token"]
        phone, tablet = bearer(first, remote=True), bearer(second, remote=True)
        path = f"/channels/{cid}/messages/{human.seq}/saved"
        agent_path = f"/channels/{dm}/messages/{agent.seq}/saved"
        assert client.get("/saved-messages").status_code == 401
        assert client.put(path).status_code == 401
        assert client.delete(path).status_code == 401
        assert client.put(f"/channels/{cid}/messages/{tool.seq}/saved", headers=local).status_code == 404
        assert client.put(f"/channels/{cid}/messages/9999/saved", headers=local).status_code == 404

        with client.websocket_connect("/ws", headers={"x-test-peer": "203.0.113.10"}) as ws1, \
                client.websocket_connect("/ws", headers={"x-test-peer": "203.0.113.11"}) as ws2:
            for ws, credential in ((ws1, first), (ws2, second)):
                ws.send_json({"last_id": None, "token": credential})
                assert saved_frame(ws) == []
            assert client.put(path, headers=phone).status_code == 204
            items = saved_frame(ws1)
            assert saved_frame(ws2) == items
            assert items == client.get("/saved-messages", headers=local).json()
            assert items[0] == {
                "channel_id": cid, "seq": human.seq, "channel_name": "Workshop",
                "channel_kind": "channel", "archived_at": None,
                "author_kind": "human", "author_id": "local", "author_name": "You",
                "text_excerpt": "original", "saved_at": items[0]["saved_at"],
            }
            assert client.put(path, headers=tablet).status_code == 204
            assert saved_frame(ws1) == saved_frame(ws2) == items
            assert client.put(agent_path, headers=local).status_code == 204
            both = saved_frame(ws1)
            assert saved_frame(ws2) == both
            assert [(i["channel_id"], i["seq"]) for i in both] == [(dm, agent.seq), (cid, human.seq)]
            assert both[0]["author_name"] == "builder"
            assert both[0]["text_excerpt"] == "agent answer"
            assert store.event_head() == head
            assert store.get_channel(cid) == channel
            assert store.queue() == [] and store.list_runs() == [] and factory.started == []

            assert client.patch(f"/channels/{cid}/messages/{human.seq}",
                                json={"text": "updated" * 50}, headers=tablet).status_code == 200
            edited = saved_frame(ws1)
            assert edited == saved_frame(ws2)
            assert edited[1]["text_excerpt"] == ("updated" * 50)[:240]
            assert client.patch(f"/channels/{cid}", json={"name": "Renamed"}, headers=local).status_code == 200
            renamed = saved_frame(ws1)
            assert renamed == saved_frame(ws2) and renamed[1]["channel_name"] == "Renamed"
            assert client.patch("/me", json={"display_name": "Owner"}, headers=local).status_code == 200
            updated = saved_frame(ws1)
            assert updated == saved_frame(ws2) and updated[1]["author_name"] == "Owner"
            assert client.delete(agent_path, headers=tablet).status_code == 204
            assert saved_frame(ws1) == saved_frame(ws2) == updated[1:]
            assert client.delete(agent_path, headers=phone).status_code == 204
            assert saved_frame(ws1) == saved_frame(ws2) == updated[1:]
            assert client.put(agent_path, headers=phone).status_code == 204
            assert saved_frame(ws1) == saved_frame(ws2)
        # A new socket with the old cursor must get current bookmarks.
        assert client.post(f"/channels/{cid}/archive", headers=local).status_code == 200
        with client.websocket_connect("/ws", headers={"x-test-peer": "203.0.113.10"}) as ws:
            ws.send_json({"last_id": head, "token": first})
            assert saved_frame(ws)[1]["archived_at"] is not None
        stored = client.get("/saved-messages", headers=tablet).json()
        assert client.get("/saved-messages", headers=tablet).headers["cache-control"] == "no-store"
    store.close()

    store, _, _, daemon, app = workspace(tmp_path)
    with TestClient(app, base_url="http://127.0.0.1") as client:
        assert client.get("/saved-messages", headers=phone).json() == stored
        assert client.get("/saved-messages", headers=bearer(daemon.token)).json() == stored
        with client.websocket_connect("/ws", headers={"x-test-peer": "203.0.113.10"}) as ws:
            ws.send_json({"last_id": None, "token": first})
            assert saved_frame(ws) == stored
    store.close()


def test_deleted_and_inaccessible_messages_are_not_disclosed(tmp_path):
    store, orch, _, daemon, app = workspace(tmp_path)
    orch.put_agent(Agent("a", "builder", "Builder", "", "codex", "", "help"))
    cid = orch.create_channel("Workshop", agent_ids=["a"], primary_agent_id="a").channel_id
    original = store.append_event(cid, "message", "human", "local", {"text": "private original"})
    other = Channel("other", "channel", "Other workspace", str(tmp_path), False)
    store.create_channel(other, [("human", "other-human")])
    hidden = store.append_event(other.channel_id, "message", "human", "other-human", {"text": "other text"})
    store.set_message_saved("other-human", other.channel_id, hidden.seq, True)
    with TestClient(app, base_url="http://127.0.0.1") as client:
        auth = bearer(daemon.token)
        path = f"/channels/{cid}/messages/{original.seq}/saved"
        hidden_path = f"/channels/{other.channel_id}/messages/{hidden.seq}/saved"
        assert client.put(hidden_path, headers=auth).status_code == 404
        assert client.delete(hidden_path, headers=auth).status_code == 404
        assert client.get("/saved-messages", headers=auth).json() == []
        assert client.put(path, headers=auth).status_code == 204
        with client.websocket_connect("/ws") as ws:
            ws.send_json({"last_id": None, "token": daemon.token})
            assert saved_frame(ws)[0]["text_excerpt"] == "private original"
            assert client.patch(f"/channels/{cid}/messages/{original.seq}",
                                json={"deleted": True}, headers=auth).status_code == 200
            assert saved_frame(ws) == []
            assert client.get("/saved-messages", headers=auth).json() == []
            assert client.put(path, headers=auth).status_code == 404
            # Text-only patches must not implicitly restore a deleted message.
            assert client.patch(f"/channels/{cid}/messages/{original.seq}",
                                json={"text": "still deleted"}, headers=auth).status_code == 200
            assert saved_frame(ws) == []
            assert client.get("/saved-messages", headers=auth).json() == []
            assert client.put(path, headers=auth).status_code == 404
            assert client.delete(path, headers=auth).status_code == 204
            assert saved_frame(ws) == []
            assert client.delete(path, headers=auth).status_code == 204
            assert saved_frame(ws) == []
        visible = store.append_event(cid, "message", "human", "local", {"text": "membership changed"})
        assert client.put(f"/channels/{cid}/messages/{visible.seq}/saved", headers=auth).status_code == 204
        # Synthetic membership removal: no public human removal action exists.
        store.remove_member(cid, "human", "local")
        assert client.get("/saved-messages", headers=auth).json() == []
        assert store.saved_messages("other-human")[0]["text_excerpt"] == "other text"
        with client.websocket_connect("/ws") as ws:
            ws.send_json({"last_id": None, "token": daemon.token})
            assert saved_frame(ws) == []
    store.close()
