from __future__ import annotations

import sqlite3
from contextlib import closing
from dataclasses import replace

import pytest

from lgt.models import Agent, Attachment, Channel, Run, WorkspaceError, avatar_shape
from lgt.store import Store


def agent(id: str) -> Agent:
    return Agent(id, id, id, "description", "codex", "default", "prompt",
                 created_at="2026-01-01T00:00:00+00:00")


@pytest.fixture
def store(tmp_path):
    db = Store(tmp_path / "test.db")
    db.put_agent(agent("a"))
    db.create_channel(Channel("c", "channel", "General", str(tmp_path), False),
                      [("human", "h"), ("agent", "a")])
    yield db
    db.close()


def test_agent_identity_lifecycle_and_dm(store):
    first = store.get_agent("a")
    assert first.hue == 0
    assert first.avatar == {"style": "ember", "seed": "a"}
    store.put_agent(replace(first, name="Renamed", hue=7, created_at="later"))
    updated = store.get_agent("a")
    assert (updated.hue, updated.created_at, updated.avatar) == (0, first.created_at, first.avatar)
    store.create_channel(Channel("dm", "dm", "a", store.get_channel("c").cwd, False),
                         [("human", "h"), ("agent", "a")])
    store.set_agent_dm_channel("a", "dm")
    assert store.get_agent("a").dm_channel_id == "dm"
    store.retire_agent("a")
    assert store.list_agents() == []
    assert len(store.list_agents(include_retired=True)) == 1
    store.put_agent(agent("b"))
    assert store.get_agent("b").hue == 1


def test_stored_critters_become_embers_with_distinct_shapes_once(tmp_path):
    db = Store(tmp_path / "old.db")
    seeds = ["one", "two", "three", "four", "five", "six", "seven", "eight"]
    for index, seed in enumerate(seeds):
        style = "bottts" if index == 0 else "critters"  # bottts was the default before critters
        db.put_agent(replace(agent(seed), avatar={"style": style, "seed": seed}, created_at=f"2026-10-0{index + 1}"))
    db.put_agent(replace(agent("lorelei"), avatar={"style": "lorelei", "seed": "x"}))
    db.conn.execute("PRAGMA user_version = 0")  # a database from before both changes
    db.close()
    db = Store(tmp_path / "old.db")
    avatars = {seed: db.get_agent(seed).avatar for seed in seeds}
    assert {avatar["style"] for avatar in avatars.values()} == {"ember"}
    assert {avatar_shape(avatar["seed"]) for avatar in avatars.values()} == set(range(8))
    assert avatars["one"]["seed"] == "one"  # the first keeps its seed; later ones move on when a shape is taken
    assert all(avatar["seed"].split("~")[0] == seed for seed, avatar in avatars.items())
    assert db.get_agent("lorelei").avatar == {"style": "lorelei", "seed": "x"}
    db.close()
    db = Store(tmp_path / "old.db")
    assert {seed: db.get_agent(seed).avatar for seed in seeds} == avatars
    db.close()


def test_new_agents_take_an_unused_avatar_shape_unless_one_was_chosen(store):
    for index in range(7):
        store.put_agent(agent(f"new-{index}"))
    seeds = [item.avatar["seed"] for item in store.list_agents()]
    assert len(seeds) == 8 and {avatar_shape(seed) for seed in seeds} == set(range(8))
    store.put_agent(replace(agent("chosen"), avatar={"style": "ember", "seed": "mine"}))
    assert store.get_agent("chosen").avatar["seed"] == "mine"


def test_avatar_shapes_match_the_desktop():
    # The same pairs are in desktop/src/lib/ember.test.ts.
    assert [avatar_shape(seed) for seed in ("scout", "mason", "a~1", "01JFZ0")] == [5, 1, 5, 0]


def test_ownership_columns_migrate_existing_database_without_changing_log(tmp_path):
    path = tmp_path / "old-routing.db"
    db = Store(path)
    db.put_agent(agent("a"))
    db.create_channel(Channel("c", "channel", "Old channel", str(tmp_path), False),
                      [("human", "h"), ("agent", "a")])
    message = db.append_event("c", "message", "human", "h", {"text": "Keep this history"})
    db.enqueue("c", message.seq, "a")
    db.create_run(Run("r", "c", "a", message.seq, 1, message.seq, "cold", "codex", str(tmp_path)))
    for table, columns in {"channels": ["primary_agent_id", "ownership_version", "allow_handoff", "focus_mode"],
                           "runs": ["task_owner_id", "ownership_version"],
                           "dispatch_queue": ["task_owner_id"]}.items():
        for column in columns:
            db.conn.execute(f"ALTER TABLE {table} DROP COLUMN {column}")
    db.close()
    reopened = Store(path)
    try:
        assert reopened.get_event("c", message.seq) == message
        assert reopened.get_channel("c").primary_agent_id is None
        assert reopened.get_channel("c").allow_handoff is True
        assert reopened.get_channel("c").focus_mode is False
        assert reopened.get_run("r").task_owner_id is None
        assert reopened.queue("c")[0].task_owner_id is None
        assert reopened.routing_state("c") == {"routing_mode": "unassigned", "active_task_agent_ids": ["a"]}
    finally:
        reopened.close()


def test_summaries_read_cursor_edits_search_and_reopen(store):
    human = store.append_event("c", "message", "human", "h", {"text": "hello"})
    agent_message = store.append_event("c", "message", "agent", "a", {"text": "old answer"},
                                       chain_id=human.chain_id)
    store.append_event("c", "tool_call", "agent", "a", {"summary": "Read app.py"},
                       chain_id=human.chain_id)
    store.append_event("c", "message_edit", "human", "h",
                       {"target_seq": agent_message.seq, "text": "new answer"}, chain_id=human.chain_id)
    summary = store.channel_summary("c", "h")
    assert summary["preview"]["text_excerpt"] == "Read app.py"
    assert summary["unread_count"] == 1
    assert store.search("old answer")["messages"] == []
    assert store.search("new answer")["messages"][0]["seq"] == agent_message.seq
    assert store.search("Read", kinds=["tool_call"])["messages"][0]["seq"] == 3
    assert store.set_read_cursor("c", "h", 2) == 2
    assert store.set_read_cursor("c", "h", 1) == 2
    assert store.channel_summary("c", "h")["unread_count"] == 0
    with pytest.raises(WorkspaceError):
        store.set_read_cursor("c", "h", 10)
    with pytest.raises(WorkspaceError):
        store.set_read_cursor("c", "h", True)
    store.append_event("c", "message_edit", "human", "h",
                       {"target_seq": agent_message.seq, "deleted": True}, chain_id=human.chain_id)
    assert store.search("new answer")["messages"] == []
    assert store.channel_summary("c", "h")["unread_count"] == 0
    store.append_event("c", "message_edit", "human", "h",
                       {"target_seq": agent_message.seq, "deleted": False}, chain_id=human.chain_id)
    assert store.search("new answer")["messages"][0]["seq"] == agent_message.seq
    assert store.channel_summary("c", "h")["unread_count"] == 0
    assert len(store.list_channel_summaries("h")) == 1
    path = store.conn.execute("PRAGMA database_list").fetchone()["file"]
    store.close()
    reopened = Store(path)
    assert reopened.search("new answer")["messages"]
    assert reopened.search("Read")["messages"]
    assert reopened.set_read_cursor("c", "h", 1) == 2
    # Fixture tearDown closes the original connection a second time harmlessly.
    reopened.close()


def test_search_finds_words_in_any_order_by_their_beginning(store):
    def say(text):
        return store.append_event("c", "message", "human", "h", {"text": text}).seq

    def found(q):
        return [row["seq"] for row in store.search(q)["messages"]]

    apart = say("Zoomed out, the map is slow. See jump.lua")
    together = say("Fix the slow zoom")
    shots = say("Three screenshots of the zoo")
    assert found("slow zoom") == [together, apart]
    assert found("map slo") == [apart]
    # The word as typed comes before words it only starts, whatever their age.
    assert found("zoo") == [shots, together, apart]
    assert found("screenshot") == [shots]
    assert found('"slow zoom"') == [together]
    assert found("jump.lu") == [apart]
    assert found("slow missing") == []
    # What a person types never becomes search syntax.
    assert found("zoom OR") == found("text:zoom") == found("NEAR(zoom") == []
    assert found("slow - zoom *") == [together, apart]
    assert found('"slow') == found("slow") == [together, apart]
    for nothing in ('""', '"', "***", "(", "' OR 1=1"):
        assert found(nothing) == []


def test_reopening_an_older_index_keeps_its_hits(store, tmp_path):
    say = store.append_event("c", "message", "human", "h", {"text": "Clay bowl"})
    store.conn.execute("DELETE FROM search_fts")
    store.conn.execute("INSERT INTO search_fts(rowid, kind, channel_id, seq, text) VALUES (77, 'message', 'c', ?, 'Clay bowl')",
                       (say.seq,))
    store.conn.execute("PRAGMA user_version = 3")
    store.close()
    with closing(Store(tmp_path / "test.db")) as reopened:
        assert [row["seq"] for row in reopened.search("bowl")["messages"]] == [say.seq]
        assert reopened.channel_summary("c", "h")["preview"]["text_excerpt"] == "Clay bowl"


def test_text_only_edit_keeps_deleted_message_out_of_search_and_preview(store, tmp_path):
    fallback = store.append_event("c", "message", "human", "h", {"text": "First sketch"})
    message = store.append_event("c", "message", "human", "h", {"text": "Clay bowl"})
    assert store.search("Clay bowl")["messages"][0]["seq"] == message.seq
    assert store.channel_summary("c", "h")["preview"]["seq"] == message.seq
    store.set_message_saved("h", "c", message.seq, True)
    store.append_event("c", "message_edit", "human", "h",
                       {"target_seq": message.seq, "deleted": True}, chain_id=message.chain_id)
    store.append_event("c", "message_edit", "human", "h",
                       {"target_seq": message.seq, "text": "Ceramic vase"}, chain_id=message.chain_id)

    assert store.search("Clay bowl")["messages"] == []
    assert store.search("Ceramic vase")["messages"] == []
    assert store.channel_summary("c", "h")["preview"]["seq"] == fallback.seq
    assert store.saved_messages("h") == []

    store.close()
    with closing(Store(tmp_path / "test.db")) as reopened:
        assert reopened.search("Ceramic vase")["messages"] == []
        assert reopened.channel_summary("c", "h")["preview"]["seq"] == fallback.seq
        assert reopened.saved_messages("h") == []

        reopened.append_event("c", "message_edit", "human", "h",
                              {"target_seq": message.seq, "deleted": False}, chain_id=message.chain_id)
        results = reopened.search("Ceramic vase")["messages"]
        assert [(row["seq"], row["text"]) for row in results] == [(message.seq, "Ceramic vase")]
        preview = reopened.channel_summary("c", "h")["preview"]
        assert (preview["seq"], preview["text_excerpt"]) == (message.seq, "Ceramic vase")
        assert reopened.saved_messages("h")[0]["text_excerpt"] == "Ceramic vase"


def test_reopen_repairs_legacy_search_rows_for_deleted_messages(store, tmp_path):
    fallback = store.append_event("c", "message", "human", "h", {"text": "First sketch"})
    message = store.append_event("c", "message", "human", "h", {"text": "Clay bowl"})
    store.append_event("c", "message_edit", "human", "h",
                       {"target_seq": message.seq, "deleted": True}, chain_id=message.chain_id)
    store.append_event("c", "message_edit", "human", "h",
                       {"target_seq": message.seq, "text": "Ceramic vase"}, chain_id=message.chain_id)
    history = store.events("c")
    # A version 1 database may still have the edited text in its derived index.
    store.conn.execute("DELETE FROM search_fts WHERE channel_id = ? AND seq = ?", ("c", message.seq))
    store.conn.execute("INSERT INTO search_fts(kind, channel_id, seq, text) VALUES ('message', ?, ?, ?)",
                       ("c", message.seq, "Ceramic vase"))
    store.conn.execute("PRAGMA user_version = 1")
    store.close()

    with closing(Store(tmp_path / "test.db")) as reopened:
        assert reopened.events("c") == history
        assert reopened.search("Ceramic vase")["messages"] == []
        assert reopened.search("First sketch")["messages"][0]["seq"] == fallback.seq
        assert reopened.channel_summary("c", "h")["preview"]["seq"] == fallback.seq


def test_run_filters_usage_limits_profile_and_attachment_quota(store):
    root = store.append_event("c", "message", "human", "h", {"text": "run"})
    run = Run("r", "c", "a", root.seq, 1, 1, "cold", "codex", "C:/workspace",
              tokens_in=10, tokens_out=5, tokens_cached_in=3, tokens_total=15,
              started_at="2026-01-01T00:00:00+00:00")
    assert store.create_run(run)
    assert len(store.list_runs(agent_id="a", status="active", limit=1)) == 1
    store.update_run("r", status="completed", error={"code": "harness", "message": "failed"})
    assert store.get_run("r").error == {"code": "harness", "message": "failed"}
    assert len(store.list_runs(status="terminal")) == 1
    assert store.usage("agent")[0]["tokens_total"] == 15
    assert store.usage("day", since="2027-01-01") == []
    assert store.usage("day", since="2026-01-01")[0]["day"] == "2026-01-01"
    assert store.usage("day", since="2025-12-31T19:00:00-05:00")[0]["tokens_total"] == 15
    with pytest.raises(WorkspaceError):
        store.usage("day", since="not-a-date")
    second = store.append_event("c", "message", "human", "h", {"text": "again"})
    assert store.create_run(replace(run, run_id="r2", trigger_seq=second.seq,
                                    started_at="2026-01-02T00:00:00+00:00"))
    assert [r.run_id for r in store.list_runs(limit=1)] == ["r"]
    assert [r.run_id for r in store.list_runs(limit=1, newest_first=True)] == ["r2"]
    queued_message = store.append_event("c", "message", "human", "h", {"text": "queued"})
    assert store.create_run(replace(run, run_id="queued", trigger_seq=queued_message.seq,
                                    started_at=None, tokens_in=0, tokens_out=0,
                                    tokens_cached_in=0, tokens_total=0))
    assert all(row["day"] is not None for row in store.usage("day"))
    assert len(store.usage("day")) == 2
    assert store.get_harness_limits("codex") is None
    store.put_harness_limits("codex", {"primary": {"usedPercent": 10}})
    assert store.get_harness_limits("codex")["primary"]["usedPercent"] == 10
    assert store.set_human_profile("h", "Ada")["display_name"] == "Ada"
    assert store.get_human_profile("h")["display_name"] == "Ada"
    store.put_attachment(Attachment("att", "c", "a", "text/plain", 8, "hash", "path",
                                    created_at="2026-01-01T00:00:00+00:00"))
    assert store.attachment_channel_bytes("c") == 8
    assert len(store.expired_unsent_attachments("2026-02-01")) == 1


def test_additive_migration_from_legacy_agent_table(tmp_path):
    path = tmp_path / "legacy.db"
    connection = sqlite3.connect(path)
    connection.execute("""CREATE TABLE agents (
        agent_id TEXT PRIMARY KEY, handle TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        description TEXT NOT NULL, harness TEXT NOT NULL, model TEXT NOT NULL,
        system_prompt TEXT NOT NULL, allowed_tools TEXT NOT NULL DEFAULT '[]',
        default_cwd TEXT, permission_mode TEXT NOT NULL DEFAULT 'bypass',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL)""")
    connection.execute("""INSERT INTO agents VALUES
        ('legacy', 'legacy', 'Legacy', '', 'codex', 'default', '', '[]', NULL,
         'bypass', '2025-01-01', '2025-01-01')""")
    connection.execute("""CREATE TABLE runs (
        run_id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, agent_id TEXT NOT NULL,
        trigger_seq INTEGER NOT NULL, delta_start_seq INTEGER NOT NULL,
        delta_end_seq INTEGER NOT NULL, session_mode TEXT NOT NULL, harness TEXT NOT NULL,
        harness_session_id TEXT, cwd TEXT NOT NULL, pgid INTEGER, status TEXT NOT NULL,
        error TEXT, exit_code INTEGER, started_at TEXT, ended_at TEXT,
        tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0)""")
    connection.execute("""INSERT INTO runs VALUES
        ('old-run', 'old-channel', 'legacy', 1, 1, 1, 'cold', 'codex', NULL, '/tmp',
         NULL, 'completed', NULL, NULL, '2025-01-01', '2025-01-01', 7, 3, 0.1)""")
    connection.execute("""INSERT INTO runs VALUES
        ('old-failed', 'old-channel', 'legacy', 2, 2, 2, 'cold', 'codex', NULL, '/tmp',
         NULL, 'failed', 'out of memory', 137,
         '2025-01-01T00:00:00+00:00', '2025-01-01T00:01:00+00:00', 0, 0, 0)""")
    connection.execute("""INSERT INTO runs VALUES
        ('old-cancelled', 'old-channel', 'legacy', 3, 3, 3, 'cold', 'codex', NULL, '/tmp',
         NULL, 'cancelled', 'cancelled by user', NULL, NULL, NULL, 0, 0, 0)""")
    connection.commit()
    connection.close()
    store = Store(path)
    assert store.get_agent("legacy").hue == 0
    assert store.get_agent("legacy").avatar["seed"] == "legacy"
    assert store.get_run("old-run").tokens_in == 7
    assert store.get_run("old-run").tokens_cached_in == 0
    assert store.get_run("old-run").tokens_total == 10
    assert store.get_run("old-run").duration_ms == 0
    failure = store.get_run("old-failed")
    assert failure.error["code"] == "oom"
    assert failure.error["exit_code"] == 137
    assert failure.duration_ms == 60000
    assert store.get_run("old-cancelled").error["code"] == "cancelled"
    persisted = store.conn.execute(
        "SELECT error, duration_ms FROM runs WHERE run_id = 'old-failed'"
    ).fetchone()
    store.close()
    reopened = Store(path)
    assert reopened.get_agent("legacy").hue == 0
    assert reopened.get_run("old-run").tokens_total == 10
    assert reopened.get_run("old-failed").error["code"] == "oom"
    assert tuple(reopened.conn.execute(
        "SELECT error, duration_ms FROM runs WHERE run_id = 'old-failed'"
    ).fetchone()) == tuple(persisted)
    reopened.close()
