import httpx
import pytest

from lgt.gateway import create_app
from lgt.models import Agent
from lgt.orchestrator import Orchestrator
from lgt.store import Store
from tests.support import ControlledFactory, eventually, settings


@pytest.fixture
async def mention_gateway(tmp_path):
    store = Store(tmp_path / "db.sqlite")
    factory = ControlledFactory()
    orch = Orchestrator(store, settings(tmp_path), factory, lambda *_: True, human_id="local")
    try:
        for agent_id, handle in (("alpha", "alpha"), ("beta", "beta"),
                                 ("colon", "beta:"), ("period", "beta.")):
            orch.put_agent(Agent(agent_id, handle, handle, "Synthetic agent", "codex", "", "Help."))
        app = create_app(orch)
        async with app.router.lifespan_context(app):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                         base_url="http://127.0.0.1") as client:
                yield client, orch, store, factory
    finally:
        store.close()


async def send(client, channel_id, text, **options):
    response = await client.post(f"/channels/{channel_id}/messages", json={"text": text, **options})
    assert response.status_code == 201, response.text
    assert response.json()["payload"]["text"] == text
    return response.json()


async def assert_dispatch(store, factory, channel_id, seq, recipients, method="mention"):
    decision, = (event for event in store.events(channel_id) if event.kind == "routing_decision"
                 and event.payload["for_seqs"] == [seq])
    assert decision.payload["method"] == method
    assert decision.payload["agents"] == recipients
    assert [item.agent_id for item in store.queue(channel_id, event_seq=seq)] == recipients

    def dispatched():
        return [runner for runner in factory.started if runner.turn.run.trigger_seq == seq]

    await eventually(lambda: len(dispatched()) >= len(recipients))
    runners = dispatched()
    assert sorted(runner.turn.agent.agent_id for runner in runners) == sorted(recipients)
    return runners


@pytest.mark.parametrize("text", ["@beta: please review", "Please review, @beta."])
async def test_gateway_routes_punctuated_mention_and_followup(mention_gateway, text):
    client, orch, store, factory = mention_gateway
    channel_id = orch.create_channel("Review", agent_ids=["alpha", "beta"], primary_agent_id="alpha").channel_id

    initial = await send(client, channel_id, text)
    assert initial["payload"]["mentions"] == ["beta"]
    runner, = await assert_dispatch(store, factory, channel_id, initial["seq"], ["beta"])
    assert store.get_channel(channel_id).primary_agent_id == "beta"
    runner.finish("Reviewed.")
    await eventually(lambda: not store.list_runs(channel_id, active_only=True))

    followup = await send(client, channel_id, "Please summarize the review.")
    assert followup["payload"]["mentions"] == []
    await assert_dispatch(store, factory, channel_id, followup["seq"], ["beta"], method="primary")


async def test_gateway_prefers_exact_handles_and_preserves_reply_overrides(mention_gateway):
    client, orch, store, factory = mention_gateway
    channel_id = orch.create_channel("Review", agent_ids=["alpha", "beta", "colon", "period"],
                                     primary_agent_id="alpha").channel_id

    initial = await send(client, channel_id, "@beta: @beta. @beta:, @alpha. and @beta, please review")
    recipients = ["colon", "period", "alpha", "beta"]
    assert initial["payload"]["mentions"] == recipients
    runners = await assert_dispatch(store, factory, channel_id, initial["seq"], recipients)
    assert store.get_channel(channel_id).primary_agent_id == "beta"
    for runner in runners:
        runner.finish("Reviewed." if runner.turn.agent.agent_id == "beta" else "")
    await eventually(lambda: not store.list_runs(channel_id, active_only=True))
    source, = (event for event in store.events(channel_id) if event.kind == "message" and event.author_id == "beta")

    reply = await send(client, channel_id, "Can you check, @alpha.", reply_to_seq=source.seq)
    assert reply["payload"]["mentions"] == ["alpha"]
    runner, = await assert_dispatch(store, factory, channel_id, reply["seq"], ["alpha"])
    runner.finish()
    await eventually(lambda: not store.list_runs(channel_id, active_only=True))

    explicit = await send(client, channel_id, "Can you check, @alpha.",
                          reply_to_seq=source.seq, mentions=["@beta:"])
    assert explicit["payload"]["mentions"] == ["colon"]
    await assert_dispatch(store, factory, channel_id, explicit["seq"], ["colon"])


async def test_gateway_does_not_shorten_unknown_handles_or_explicit_recipients(mention_gateway):
    client, orch, store, factory = mention_gateway
    channel_id = orch.create_channel("Review", agent_ids=["alpha", "beta"], primary_agent_id="alpha").channel_id

    response = await client.post(f"/channels/{channel_id}/messages", json={"text": "Review", "mentions": ["@beta."]})
    assert response.status_code == 400

    message = await send(client, channel_id, "@beta:review @beta.docs. @beta.. @Beta. @unknown:")
    assert message["payload"]["mentions"] == []
    await assert_dispatch(store, factory, channel_id, message["seq"], ["alpha"], method="primary")


@pytest.mark.parametrize("text", ["@beta: please review", "Please review, @beta."])
async def test_agent_output_delegates_punctuated_mentions_without_changing_primary(mention_gateway, text):
    client, orch, store, factory = mention_gateway
    channel_id = orch.create_channel("Review", agent_ids=["alpha", "beta"], primary_agent_id="alpha").channel_id

    message = await send(client, channel_id, "Ask for a review.")
    runner, = await assert_dispatch(store, factory, channel_id, message["seq"], ["alpha"], method="primary")
    runner.finish(text)
    await eventually(lambda: any(event.kind == "message" and event.author_id == "alpha"
                                 for event in store.events(channel_id)))
    delegation, = (event for event in store.events(channel_id) if event.kind == "message" and event.author_id == "alpha")
    assert delegation.payload["mentions"] == ["beta"]
    await assert_dispatch(store, factory, channel_id, delegation.seq, ["beta"])
    assert store.get_channel(channel_id).primary_agent_id == "alpha"


@pytest.mark.parametrize("focus", [False, True], ids=["focus-off", "focus-on"])
@pytest.mark.parametrize(("kind", "text", "recipients"), [
    ("dm", "My handle is @alpha.", []),
    ("channel", "My handle is @alpha.", []),
    ("channel", "My handle is @alpha. @beta, please review. Thanks, @beta.", ["beta"]),
], ids=["dm-self", "channel-self", "channel-self-and-peer"])
async def test_agent_output_ignores_its_own_ordinary_mention(mention_gateway, focus, kind, text, recipients):
    client, orch, store, factory = mention_gateway
    if kind == "dm":
        channel_id = store.get_agent("alpha").dm_channel_id
    else:
        channel_id = orch.create_channel("Review", agent_ids=["alpha", "beta"], primary_agent_id="alpha").channel_id
    response = await client.patch(f"/channels/{channel_id}", json={"focus_mode": focus})
    assert response.status_code == 200, response.text
    assert response.json()["focus_mode"] is focus

    message = await send(client, channel_id, "@alpha, what is your handle?")
    assert message["payload"]["mentions"] == ["alpha"]
    runner, = await assert_dispatch(store, factory, channel_id, message["seq"], ["alpha"])
    runner.finish(text)
    await eventually(lambda: store.get_run(runner.turn.run.run_id).status == "completed")

    reply, = (event for event in store.events(channel_id) if event.kind == "message" and event.author_id == "alpha")
    assert reply.payload["text"] == text
    assert reply.payload["mentions"] == recipients
    assert [item.agent_id for item in store.queue(channel_id, event_seq=reply.seq)] == recipients
    if recipients:
        peer, = await assert_dispatch(store, factory, channel_id, reply.seq, recipients)
        peer.finish("Reviewed.")
    await eventually(lambda: not store.list_runs(channel_id, active_only=True))

    assert [runner.turn.agent.agent_id for runner in factory.started] == ["alpha", *recipients]
    transfers = [event for event in store.events(channel_id) if event.kind == "agent_transfer"]
    assert [(event.payload["mode"], event.payload["status"], event.payload["targets"]) for event in transfers] == [
        ("delegation", "requested", [agent_id]) for agent_id in recipients
    ]


@pytest.mark.parametrize("focus", [False, True], ids=["focus-off", "focus-on"])
@pytest.mark.parametrize("mode", ["delegation", "handoff"])
async def test_agent_output_still_rejects_explicit_self_transfers(mention_gateway, focus, mode):
    client, orch, store, factory = mention_gateway
    channel_id = orch.create_channel("Review", agent_ids=["alpha", "beta"], primary_agent_id="alpha").channel_id
    response = await client.patch(f"/channels/{channel_id}", json={"focus_mode": focus})
    assert response.status_code == 200, response.text

    message = await send(client, channel_id, "@alpha, please review.")
    runner, = await assert_dispatch(store, factory, channel_id, message["seq"], ["alpha"])
    runner.finish(f"<@alpha:{mode}> I'll take this. @beta, please review.")

    await eventually(lambda: store.get_run(runner.turn.run.run_id).status == "failed")
    assert store.get_run(runner.turn.run.run_id).error["message"] == "an agent cannot transfer a task to itself"
    assert not any(event.kind == "agent_transfer" for event in store.events(channel_id))
    assert len(factory.started) == 1
