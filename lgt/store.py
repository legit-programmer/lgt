"""SQLite persistence for the multi-agent workspace."""

from __future__ import annotations

import json
import re
import sqlite3
from contextlib import contextmanager
from dataclasses import asdict
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Iterator

from .models import (
    DEFAULT_AVATAR_STYLE, Agent, Attachment, Channel, Event, QueueItem, Run, Session,
    WorkspaceError, distinct_avatar_seed, new_id, utc_now,
)
from .run_errors import duration_ms as calculate_duration_ms, normalize_error


_UNSET = object()
_RUN_UPDATE_FIELDS = frozenset({
    "trigger_seq", "delta_start_seq", "delta_end_seq", "session_mode", "harness",
    "harness_session_id", "cwd", "pgid", "status", "error", "exit_code",
    "started_at", "ended_at", "duration_ms", "tokens_in", "tokens_out",
    "tokens_cached_in", "tokens_cache_creation", "tokens_reasoning", "tokens_total",
    "model_context_window", "context_tokens", "task_owner_id", "ownership_version",
})


def _dump(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _load(value: str) -> Any:
    return json.loads(value)


def _error(value: str | None) -> dict[str, Any] | str | None:
    if value is None:
        return None
    if not value.startswith("{"):
        return value
    try:
        parsed = json.loads(value)
        return parsed if isinstance(parsed, dict) else value
    except (ValueError, TypeError):
        return value


def _agent(row: sqlite3.Row) -> Agent:
    return Agent(
        agent_id=row["agent_id"], handle=row["handle"], name=row["name"],
        description=row["description"], harness=row["harness"], model=row["model"],
        reasoning_effort=row["reasoning_effort"],
        system_prompt=row["system_prompt"], allowed_tools=_load(row["allowed_tools"]),
        default_cwd=row["default_cwd"], permission_mode=row["permission_mode"],
        avatar=_load(row["avatar"]), hue=row["hue"],
        extra_args=_load(row["extra_args"]), command=_load(row["command"]),
        retired_at=row["retired_at"], dm_channel_id=row["dm_channel_id"],
        created_at=row["created_at"], updated_at=row["updated_at"],
    )


def _channel(row: sqlite3.Row) -> Channel:
    return Channel(
        channel_id=row["channel_id"], kind=row["kind"], name=row["name"], cwd=row["cwd"],
        cwd_managed=bool(row["cwd_managed"]), next_seq=row["next_seq"],
        rendered_chars_since_checkpoint=row["rendered_chars_since_checkpoint"],
        created_at=row["created_at"], archived_at=row["archived_at"],
        primary_agent_id=row["primary_agent_id"], ownership_version=row["ownership_version"],
        allow_handoff=bool(row["allow_handoff"]),
        focus_mode=bool(row["focus_mode"]), checkpoint_mode=row["checkpoint_mode"],
        everything=bool(row["everything"]),
    )


def _event(row: sqlite3.Row) -> Event:
    return Event(
        id=row["id"], channel_id=row["channel_id"], seq=row["seq"], ts=row["ts"],
        kind=row["kind"], author_kind=row["author_kind"], author_id=row["author_id"],
        run_id=row["run_id"], chain_id=row["chain_id"], hop=row["hop"],
        payload=_load(row["payload"]),
    )


def _run(row: sqlite3.Row) -> Run:
    error = _error(row["error"])
    if row["status"] in {"failed", "cancelled"}:
        error = normalize_error(error, row["exit_code"])
    elapsed = row["duration_ms"]
    if elapsed is None and row["started_at"] and row["ended_at"]:
        try:
            elapsed = calculate_duration_ms(row["started_at"], row["ended_at"])
        except (ValueError, TypeError):
            pass
    return Run(
        run_id=row["run_id"], channel_id=row["channel_id"], agent_id=row["agent_id"],
        trigger_seq=row["trigger_seq"], delta_start_seq=row["delta_start_seq"],
        delta_end_seq=row["delta_end_seq"], session_mode=row["session_mode"],
        harness=row["harness"], cwd=row["cwd"],
        harness_session_id=row["harness_session_id"], pgid=row["pgid"],
        status=row["status"], error=error, exit_code=row["exit_code"],
        started_at=row["started_at"], ended_at=row["ended_at"],
        duration_ms=elapsed, tokens_in=row["tokens_in"],
        tokens_out=row["tokens_out"], tokens_cached_in=row["tokens_cached_in"],
        tokens_cache_creation=row["tokens_cache_creation"],
        tokens_reasoning=row["tokens_reasoning"], tokens_total=row["tokens_total"],
        model_context_window=row["model_context_window"], context_tokens=row["context_tokens"],
        task_owner_id=row["task_owner_id"],
        ownership_version=row["ownership_version"],
    )


def _session(row: sqlite3.Row) -> Session:
    return Session(
        agent_id=row["agent_id"], channel_id=row["channel_id"], harness=row["harness"],
        harness_session_id=row["harness_session_id"], cwd=row["cwd"],
        last_seen_seq=row["last_seen_seq"], config_fingerprint=row["config_fingerprint"],
        last_run_status=row["last_run_status"], last_used_at=row["last_used_at"],
    )


def _queue_item(row: sqlite3.Row) -> QueueItem:
    return QueueItem(
        queue_id=row["queue_id"], channel_id=row["channel_id"],
        event_seq=row["event_seq"], agent_id=row["agent_id"],
        wait_for=_load(row["wait_for"]), state=row["state"], created_at=row["created_at"],
        task_owner_id=row["task_owner_id"],
    )


def _attachment(row: sqlite3.Row) -> Attachment:
    return Attachment(
        attachment_id=row["attachment_id"], channel_id=row["channel_id"],
        filename=row["filename"], media_type=row["media_type"],
        size_bytes=row["size_bytes"], sha256=row["sha256"], path=row["path"],
        message_seq=row["message_seq"], created_at=row["created_at"],
    )


class Store:
    """Synchronous SQLite event store.

    Mutating methods use transactions and safely compose inside an explicit
    ``transaction()`` block. Missing records raise ``KeyError``; invalid
    non-human root events without a chain raise ``WorkspaceError``.
    """

    def __init__(self, path: str | Path, *, default_checkpoint_mode: str = "deferred"):
        self.default_checkpoint_mode = default_checkpoint_mode
        self.conn = sqlite3.connect(str(path), isolation_level=None, timeout=30)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys = ON")
        self.conn.execute("PRAGMA busy_timeout = 30000")
        self.conn.execute("PRAGMA journal_mode = WAL")
        schema = Path(__file__).with_name("schema.sql").read_text(encoding="utf-8")
        self.conn.executescript(schema)
        self._savepoint_counter = 0
        self._migrate()

    def create_device(self, name: str, credential_hash: str) -> dict[str, Any]:
        device_id = new_id()
        with self.transaction():
            self.conn.execute(
                "INSERT INTO devices(device_id, name, credential_hash, created_at) VALUES (?, ?, ?, ?)",
                (device_id, name, credential_hash, utc_now()),
            )
        return self.get_device(device_id)

    def get_device(self, device_id: str) -> dict[str, Any]:
        row = self.conn.execute(
            "SELECT device_id, name, created_at, last_used_at, revoked_at FROM devices WHERE device_id = ?",
            (device_id,),
        ).fetchone()
        if row is None:
            raise KeyError(device_id)
        return dict(row)

    def list_devices(self) -> list[dict[str, Any]]:
        return [dict(row) for row in self.conn.execute(
            "SELECT device_id, name, created_at, last_used_at, revoked_at FROM devices ORDER BY created_at, device_id",
        )]

    def device_for_credential(self, credential_hash: str) -> dict[str, Any] | None:
        row = self.conn.execute(
            "SELECT device_id, name, created_at, last_used_at, revoked_at FROM devices "
            "WHERE credential_hash = ? AND revoked_at IS NULL", (credential_hash,),
        ).fetchone()
        return dict(row) if row is not None else None

    def touch_device(self, device_id: str) -> None:
        # Last connection is minute-granular to avoid writes for every media fetch.
        self.conn.execute(
            "UPDATE devices SET last_used_at = ? WHERE device_id = ? AND revoked_at IS NULL "
            "AND (last_used_at IS NULL OR julianday(?) - julianday(last_used_at) >= 1.0 / 1440)",
            (now := utc_now(), device_id, now),
        )

    def rename_device(self, device_id: str, name: str) -> dict[str, Any]:
        self.get_device(device_id)
        self.conn.execute("UPDATE devices SET name = ? WHERE device_id = ?", (name, device_id))
        return self.get_device(device_id)

    def revoke_device(self, device_id: str) -> dict[str, Any]:
        self.get_device(device_id)
        self.conn.execute(
            "UPDATE devices SET revoked_at = COALESCE(revoked_at, ?) WHERE device_id = ?",
            (utc_now(), device_id),
        )
        return self.get_device(device_id)

    def _migrate(self) -> None:
        """Add columns to databases created before the current schema."""
        additions = {
            "agents": {
                "reasoning_effort": "TEXT",
                "avatar": "TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(avatar))",
                "hue": "INTEGER", "extra_args": "TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(extra_args))",
                "command": "TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(command))",
                "retired_at": "TEXT", "dm_channel_id": "TEXT REFERENCES channels(channel_id)",
            },
            "runs": {
                "task_owner_id": "TEXT REFERENCES agents(agent_id)",
                "ownership_version": "INTEGER NOT NULL DEFAULT 0",
                "duration_ms": "INTEGER", "tokens_cached_in": "INTEGER NOT NULL DEFAULT 0",
                "tokens_cache_creation": "INTEGER NOT NULL DEFAULT 0",
                "tokens_reasoning": "INTEGER NOT NULL DEFAULT 0",
                "tokens_total": "INTEGER NOT NULL DEFAULT 0", "model_context_window": "INTEGER",
                "context_tokens": "INTEGER",
            },
            "channels": {
                "primary_agent_id": "TEXT REFERENCES agents(agent_id)",
                "ownership_version": "INTEGER NOT NULL DEFAULT 0",
                "allow_handoff": "INTEGER NOT NULL DEFAULT 1 CHECK (allow_handoff IN (0, 1))",
                "checkpoint_mode": "TEXT NOT NULL DEFAULT 'deferred' CHECK (checkpoint_mode IN ('deferred', 'cli'))",
                "focus_mode": "INTEGER NOT NULL DEFAULT 0 CHECK (focus_mode IN (0, 1))",
                "everything": "INTEGER NOT NULL DEFAULT 0 CHECK (everything IN (0, 1))",
            },
            "dispatch_queue": {"task_owner_id": "TEXT REFERENCES agents(agent_id)"},
            "everything_tasks": {
                "carrier_chain_id": "INTEGER",
                "focus_mode": "INTEGER CHECK (focus_mode IN (0, 1))",
                "looked_at": "TEXT", "looked_seq": "INTEGER NOT NULL DEFAULT 0",
                "looks": "INTEGER NOT NULL DEFAULT 0",
            },
        }
        with self.transaction():
            for table, columns in additions.items():
                existing = {row["name"] for row in self.conn.execute(f"PRAGMA table_info({table})")}
                for column, declaration in columns.items():
                    if column not in existing:
                        self.conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {declaration}")
                        if table == "channels" and column == "checkpoint_mode":
                            self.conn.execute("UPDATE channels SET checkpoint_mode = ?", (self.default_checkpoint_mode,))
            # Created here because older databases only gain the column above.
            self.conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS channels_one_everything_idx "
                              "ON channels(everything) WHERE everything = 1")
            self.conn.execute(
                """UPDATE runs SET tokens_total = tokens_in + tokens_out
                   WHERE tokens_total = 0 AND (tokens_in != 0 OR tokens_out != 0)"""
            )
            for row in self.conn.execute(
                """SELECT run_id, status, error, exit_code, started_at, ended_at,
                          duration_ms FROM runs
                   WHERE status IN ('failed', 'cancelled') OR
                         (duration_ms IS NULL AND started_at IS NOT NULL AND ended_at IS NOT NULL)"""
            ):
                updates: dict[str, Any] = {}
                if row["status"] in {"failed", "cancelled"}:
                    current = _error(row["error"])
                    normalized = normalize_error(current, row["exit_code"])
                    if current != normalized:
                        updates["error"] = _dump(normalized)
                if row["duration_ms"] is None and row["started_at"] and row["ended_at"]:
                    try:
                        updates["duration_ms"] = calculate_duration_ms(row["started_at"], row["ended_at"])
                    except (ValueError, TypeError):
                        pass
                if updates:
                    assignments = ", ".join(f"{column} = ?" for column in updates)
                    self.conn.execute(f"UPDATE runs SET {assignments} WHERE run_id = ?",
                                      (*updates.values(), row["run_id"]))
            rows = list(self.conn.execute("SELECT agent_id FROM agents WHERE hue IS NULL ORDER BY created_at, rowid"))
            count = self.conn.execute("SELECT count(*) FROM agents WHERE hue IS NOT NULL").fetchone()[0]
            for row in rows:
                self.conn.execute("UPDATE agents SET hue = ?, avatar = ? WHERE agent_id = ?",
                                  (count % 8, _dump({"style": "critters", "seed": row["agent_id"]}), row["agent_id"]))
                count += 1
            # Version 1: the default avatar style moved from bottts to critters. Runs
            # once, so an avatar later set to bottts on purpose is left alone.
            version = self.conn.execute("PRAGMA user_version").fetchone()[0]
            if version < 1:
                self.conn.execute(
                    """UPDATE agents SET avatar = json_set(avatar, '$.style', 'critters')
                       WHERE json_extract(avatar, '$.style') = 'bottts'"""
                )
            # Version 3: every critter becomes an Ember. Seeds move on where two agents
            # would share a body shape. Agents are configuration, so the log is untouched.
            if version < 3:
                taken: list[str] = []
                for row in self.conn.execute(
                    """SELECT agent_id, json_extract(avatar, '$.seed') AS seed FROM agents
                       WHERE json_extract(avatar, '$.style') = 'critters'
                       ORDER BY retired_at IS NOT NULL, created_at, rowid""",
                ).fetchall():
                    seed = distinct_avatar_seed(row["seed"], taken)
                    taken.append(seed)
                    self.conn.execute("UPDATE agents SET avatar = ? WHERE agent_id = ?",
                                      (_dump({"style": DEFAULT_AVATAR_STYLE, "seed": seed}), row["agent_id"]))
            has_search_index = self.conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'search_fts'"
            ).fetchone() is not None
            if not has_search_index:
                self.conn.execute(
                    "CREATE VIRTUAL TABLE search_fts USING fts5(kind, channel_id UNINDEXED, seq UNINDEXED, text)"
                )
            # Version 2 repairs search rows left behind by text-only edits of deleted messages.
            # Version 4 gives each search row its event's id, so one is found without reading them all.
            if not has_search_index or version < 4:
                self._rebuild_search()
            if version < 4:
                self.conn.execute("PRAGMA user_version = 4")

    def close(self) -> None:
        self.conn.close()

    @contextmanager
    def transaction(self) -> Iterator[None]:
        """Start an immediate transaction or a savepoint when nested."""
        if self.conn.in_transaction:
            self._savepoint_counter += 1
            savepoint = f"lgt_sp_{self._savepoint_counter}"
            self.conn.execute(f"SAVEPOINT {savepoint}")
            try:
                yield
                self.conn.execute(f"RELEASE SAVEPOINT {savepoint}")
            except BaseException:
                self.conn.execute(f"ROLLBACK TO SAVEPOINT {savepoint}")
                self.conn.execute(f"RELEASE SAVEPOINT {savepoint}")
                raise
            return

        self.conn.execute("BEGIN IMMEDIATE")
        try:
            yield
            self.conn.commit()
        except BaseException:
            if self.conn.in_transaction:
                self.conn.rollback()
            raise

    def put_agent(self, agent: Agent) -> None:
        with self.transaction():
            existing = self.conn.execute("SELECT hue, created_at FROM agents WHERE agent_id = ?", (agent.agent_id,)).fetchone()
            hue = existing["hue"] if existing else self.conn.execute("SELECT count(*) FROM agents").fetchone()[0] % 8
            avatar = agent.avatar
            if not existing and avatar == {"style": DEFAULT_AVATAR_STYLE, "seed": agent.agent_id}:
                # Nobody chose this one, so give it a shape its teammates don't have.
                taken = [row["seed"] for row in self.conn.execute(
                    "SELECT json_extract(avatar, '$.seed') AS seed FROM agents WHERE retired_at IS NULL")]
                avatar = {**avatar, "seed": distinct_avatar_seed(agent.agent_id, taken)}
            self.conn.execute(
                """INSERT INTO agents (
                       agent_id, handle, name, description, harness, model, reasoning_effort,
                       system_prompt, allowed_tools, default_cwd, permission_mode,
                       avatar, hue, extra_args, command, retired_at, dm_channel_id,
                       created_at, updated_at
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(agent_id) DO UPDATE SET
                       handle=excluded.handle, name=excluded.name,
                       description=excluded.description, harness=excluded.harness,
                       model=excluded.model, reasoning_effort=excluded.reasoning_effort,
                       system_prompt=excluded.system_prompt,
                       allowed_tools=excluded.allowed_tools, default_cwd=excluded.default_cwd,
                       permission_mode=excluded.permission_mode,
                       avatar=excluded.avatar, extra_args=excluded.extra_args,
                       command=excluded.command,
                       retired_at=COALESCE(agents.retired_at, excluded.retired_at),
                       dm_channel_id=COALESCE(excluded.dm_channel_id, agents.dm_channel_id),
                       updated_at=excluded.updated_at""",
                (
                    agent.agent_id, agent.handle, agent.name, agent.description,
                    agent.harness, agent.model, agent.reasoning_effort, agent.system_prompt,
                    _dump(agent.allowed_tools), agent.default_cwd, agent.permission_mode,
                    _dump(avatar), hue, _dump(agent.extra_args), _dump(agent.command),
                    agent.retired_at, agent.dm_channel_id,
                    existing["created_at"] if existing else agent.created_at, agent.updated_at,
                ),
            )

    def get_agent(self, agent_id: str) -> Agent:
        row = self.conn.execute("SELECT * FROM agents WHERE agent_id = ?", (agent_id,)).fetchone()
        if row is None:
            raise KeyError(agent_id)
        return _agent(row)

    def list_agents(self, include_retired: bool = False) -> list[Agent]:
        where = "" if include_retired else " WHERE retired_at IS NULL"
        return [_agent(row) for row in self.conn.execute(f"SELECT * FROM agents{where} ORDER BY agent_id")]

    def retire_agent(self, agent_id: str) -> Agent:
        with self.transaction():
            cursor = self.conn.execute("UPDATE agents SET retired_at = COALESCE(retired_at, ?), updated_at = ? WHERE agent_id = ?",
                                       (utc_now(), utc_now(), agent_id))
            if not cursor.rowcount:
                raise KeyError(agent_id)
            return self.get_agent(agent_id)

    def set_agent_dm_channel(self, agent_id: str, channel_id: str) -> None:
        with self.transaction():
            cursor = self.conn.execute("UPDATE agents SET dm_channel_id = ? WHERE agent_id = ?",
                                       (channel_id, agent_id))
            if not cursor.rowcount:
                raise KeyError(agent_id)

    def create_channel(self, channel: Channel, members: list[tuple[str, str]]) -> None:
        with self.transaction():
            self.conn.execute(
                """INSERT INTO channels (
                       channel_id, kind, name, cwd, cwd_managed, next_seq,
                       rendered_chars_since_checkpoint, created_at, archived_at,
                       primary_agent_id, ownership_version, allow_handoff, focus_mode, checkpoint_mode,
                       everything
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    channel.channel_id, channel.kind, channel.name, channel.cwd,
                    int(channel.cwd_managed), channel.next_seq,
                    channel.rendered_chars_since_checkpoint, channel.created_at,
                    channel.archived_at, channel.primary_agent_id, channel.ownership_version,
                    int(channel.allow_handoff), int(channel.focus_mode), channel.checkpoint_mode,
                    int(channel.everything),
                ),
            )
            for member_kind, member_id in members:
                self.conn.execute(
                    """INSERT INTO channel_members
                       (channel_id, member_kind, member_id, joined_at)
                       VALUES (?, ?, ?, ?)""",
                    (channel.channel_id, member_kind, member_id, utc_now()),
                )

    def get_channel(self, channel_id: str) -> Channel:
        row = self.conn.execute("SELECT * FROM channels WHERE channel_id = ?", (channel_id,)).fetchone()
        if row is None:
            raise KeyError(channel_id)
        return _channel(row)

    def list_channels(self, human_id: str | None = None) -> list[Channel]:
        if human_id is None:
            rows = self.conn.execute("SELECT * FROM channels ORDER BY created_at, channel_id")
        else:
            rows = self.conn.execute(
                """SELECT c.* FROM channels AS c
                   JOIN channel_members AS m ON m.channel_id = c.channel_id
                   WHERE m.member_kind = 'human' AND m.member_id = ?
                   ORDER BY c.created_at, c.channel_id""",
                (human_id,),
            )
        return [_channel(row) for row in rows]

    def members(self, channel_id: str) -> list[dict[str, str]]:
        if self.conn.execute("SELECT 1 FROM channels WHERE channel_id = ?", (channel_id,)).fetchone() is None:
            raise KeyError(channel_id)
        return [
            dict(row)
            for row in self.conn.execute(
                """SELECT member_kind, member_id, joined_at FROM channel_members
                   WHERE channel_id = ? ORDER BY joined_at, member_kind, member_id""",
                (channel_id,),
            )
        ]

    def add_member(self, channel_id: str, kind: str, id: str) -> bool:
        """Insert a member and report whether it was new."""
        with self.transaction():
            if self.conn.execute("SELECT 1 FROM channels WHERE channel_id = ?", (channel_id,)).fetchone() is None:
                raise KeyError(channel_id)
            cursor = self.conn.execute(
                """INSERT INTO channel_members (channel_id, member_kind, member_id, joined_at)
                   VALUES (?, ?, ?, ?) ON CONFLICT(channel_id, member_kind, member_id) DO NOTHING""",
                (channel_id, kind, id, utc_now()),
            )
            return cursor.rowcount == 1

    def remove_member(self, channel_id: str, kind: str, id: str) -> None:
        with self.transaction():
            cursor = self.conn.execute(
                """DELETE FROM channel_members
                   WHERE channel_id = ? AND member_kind = ? AND member_id = ?""",
                (channel_id, kind, id),
            )
            if cursor.rowcount == 0:
                raise KeyError((channel_id, kind, id))

    def set_channel_cwd(self, channel_id: str, cwd: str, managed: bool) -> None:
        with self.transaction():
            cursor = self.conn.execute(
                "UPDATE channels SET cwd = ?, cwd_managed = ? WHERE channel_id = ?",
                (cwd, int(managed), channel_id),
            )
            if cursor.rowcount == 0:
                raise KeyError(channel_id)

    def archive_channel(self, channel_id: str) -> None:
        with self.transaction():
            cursor = self.conn.execute(
                "UPDATE channels SET archived_at = COALESCE(archived_at, ?) WHERE channel_id = ?",
                (utc_now(), channel_id),
            )
            if cursor.rowcount == 0:
                raise KeyError(channel_id)

    def patch_channel(self, channel_id: str, *, name: str | None = None,
                      archived: bool | None = None, allow_handoff: bool | None = None,
                      focus_mode: bool | None = None,
                      checkpoint_mode: str | None = None) -> Channel:
        with self.transaction():
            channel = self.get_channel(channel_id)
            if name is not None:
                if not name.strip():
                    raise WorkspaceError("channel name cannot be empty")
                self.conn.execute("UPDATE channels SET name = ? WHERE channel_id = ?", (name.strip(), channel_id))
            if archived is not None:
                self.conn.execute("UPDATE channels SET archived_at = ? WHERE channel_id = ?",
                                  (utc_now() if archived and channel.archived_at is None else
                                   channel.archived_at if archived else None, channel_id))
            if allow_handoff is not None:
                self.conn.execute("UPDATE channels SET allow_handoff = ? WHERE channel_id = ?",
                                  (int(allow_handoff), channel_id))
            if checkpoint_mode is not None:
                self.conn.execute("UPDATE channels SET checkpoint_mode = ? WHERE channel_id = ?",
                                  (checkpoint_mode, channel_id))
            if focus_mode is not None:
                self.conn.execute("UPDATE channels SET focus_mode = ? WHERE channel_id = ?",
                                  (int(focus_mode), channel_id))
            return self.get_channel(channel_id)

    def set_primary_agent(self, channel_id: str, agent_id: str) -> None:
        with self.transaction():
            self.conn.execute(
                "UPDATE channels SET primary_agent_id = ?, ownership_version = ownership_version + 1 WHERE channel_id = ?",
                (agent_id, channel_id),
            )

    def routing_state(self, channel_id: str) -> dict[str, Any]:
        channel = self.get_channel(channel_id)
        members = {m["member_id"] for m in self.members(channel_id) if m["member_kind"] == "agent"
                   and not self.get_agent(m["member_id"]).retired_at}
        owners = {r.task_owner_id or r.agent_id for r in self.list_runs(channel_id, active_only=True)}
        owners.update(q.task_owner_id or q.agent_id for q in self.queue(channel_id, "awaiting_agent"))
        owners.intersection_update(members)
        primary = channel.primary_agent_id if channel.primary_agent_id in members else None
        return {"routing_mode": "dm" if channel.kind == "dm" else
                "primary" if primary else "unassigned",
                "active_task_agent_ids": sorted(owners)}

    def transfer_task_owner(self, channel_id: str, chain_id: int, source: str, target: str) -> None:
        """Attribute the transferred task and its delegated work to its receiver."""
        with self.transaction():
            self.conn.execute(
                """UPDATE runs SET task_owner_id = ? WHERE channel_id = ?
                   AND COALESCE(task_owner_id, agent_id) = ?
                   AND status NOT IN ('completed', 'failed', 'cancelled')
                   AND trigger_seq IN (SELECT seq FROM events WHERE channel_id = ? AND chain_id = ?)""",
                (target, channel_id, source, channel_id, chain_id),
            )
            self.conn.execute(
                """UPDATE dispatch_queue SET task_owner_id = ? WHERE channel_id = ?
                   AND COALESCE(task_owner_id, agent_id) = ? AND state = 'awaiting_agent'
                   AND event_seq IN (SELECT seq FROM events WHERE channel_id = ? AND chain_id = ?)""",
                (target, channel_id, source, channel_id, chain_id),
            )

    def append_event(
        self,
        channel_id: str,
        kind: str,
        author_kind: str,
        author_id: str,
        payload: dict[str, Any],
        *,
        run_id: str | None = None,
        chain_id: int | None = None,
        hop: int = 0,
        rendered_chars: int = 0,
    ) -> Event:
        with self.transaction():
            channel = self.conn.execute(
                "SELECT next_seq FROM channels WHERE channel_id = ?", (channel_id,),
            ).fetchone()
            if channel is None:
                raise KeyError(channel_id)
            seq = channel["next_seq"]

            # A human event without a parent starts a new chain. Predicting the
            # next AUTOINCREMENT id is safe under BEGIN IMMEDIATE and lets the
            # row point to itself without ever updating an immutable event.
            event_id = self.conn.execute(
                """SELECT max(
                       COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'events'), 0),
                       COALESCE((SELECT max(id) FROM events), 0)
                   ) + 1"""
            ).fetchone()[0]
            # So does work arriving from another conversation via Everything.
            if author_kind in {"human", "everything"} and chain_id is None:
                chain_id = event_id
            elif chain_id is None:
                raise WorkspaceError("non-human events must include their originating chain_id")

            self.conn.execute(
                """INSERT INTO events (
                       id, channel_id, seq, ts, kind, author_kind, author_id,
                       run_id, chain_id, hop, payload
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    event_id, channel_id, seq, utc_now(), kind, author_kind, author_id,
                    run_id, chain_id, hop, _dump(payload),
                ),
            )
            self.conn.execute(
                """UPDATE channels
                   SET next_seq = ?,
                       rendered_chars_since_checkpoint = rendered_chars_since_checkpoint + ?
                   WHERE channel_id = ?""",
                (seq + 1, rendered_chars, channel_id),
            )
            self._index_event(event_id, channel_id, seq, kind, payload)
            row = self.conn.execute("SELECT * FROM events WHERE id = ?", (event_id,)).fetchone()
            return _event(row)

    def _index_event(self, event_id: int, channel_id: str, seq: int, kind: str, payload: dict[str, Any]) -> None:
        if kind == "message":
            self.conn.execute("INSERT INTO search_fts(rowid, kind, channel_id, seq, text) VALUES (?, ?, ?, ?, ?)",
                              (event_id, kind, channel_id, seq, payload.get("text", "")))
        elif kind == "tool_call":
            summary = payload.get("summary") or payload.get("label") or ""
            self.conn.execute("INSERT INTO search_fts(rowid, kind, channel_id, seq, text) VALUES (?, ?, ?, ?, ?)",
                              (event_id, kind, channel_id, seq, summary))
        elif kind == "message_edit":
            target = payload.get("target_seq")
            original = self.conn.execute(
                "SELECT id, payload FROM events WHERE channel_id = ? AND seq = ? AND kind = 'message'",
                (channel_id, target),
            ).fetchone()
            if original:
                self.conn.execute("DELETE FROM search_fts WHERE rowid = ?", (original["id"],))
                if not self._message_deleted(channel_id, target, through_seq=seq):
                    latest_text = self.conn.execute(
                        """SELECT json_extract(payload, '$.text') AS text FROM events
                           WHERE channel_id = ? AND kind = 'message_edit'
                           AND seq <= ? AND json_extract(payload, '$.target_seq') = ?
                           AND json_type(payload, '$.text') IS NOT NULL
                           ORDER BY seq DESC LIMIT 1""",
                        (channel_id, seq, target),
                    ).fetchone()
                    text = (latest_text["text"] if latest_text else
                            _load(original["payload"]).get("text", ""))
                    self.conn.execute("INSERT INTO search_fts(rowid, kind, channel_id, seq, text) VALUES (?, 'message', ?, ?, ?)",
                                      (original["id"], channel_id, target, text))

    def _rebuild_search(self) -> None:
        self.conn.execute("DELETE FROM search_fts")
        for row in self.conn.execute("SELECT id, channel_id, seq, kind, payload FROM events ORDER BY id"):
            self._index_event(row["id"], row["channel_id"], row["seq"], row["kind"], _load(row["payload"]))

    def events(
        self,
        channel_id: str,
        from_seq: int = 1,
        to_seq: int | None = None,
        limit: int | None = None,
    ) -> list[Event]:
        sql = "SELECT * FROM events WHERE channel_id = ? AND seq >= ?"
        params: list[Any] = [channel_id, from_seq]
        if to_seq is not None:
            sql += " AND seq <= ?"
            params.append(to_seq)
        sql += " ORDER BY seq ASC"
        if limit is not None:
            if limit <= 0:
                return []
            sql += " LIMIT ?"
            params.append(limit)
        return [_event(row) for row in self.conn.execute(sql, params)]

    def latest_context_reset_seq(self, channel_id: str, *, after_seq: int) -> int:
        return self.conn.execute(
            "SELECT COALESCE(MAX(seq), 0) FROM events WHERE channel_id = ? AND seq > ? AND kind = 'context_reset'",
            (channel_id, after_seq),
        ).fetchone()[0]

    def scrollback(
        self,
        channel_id: str,
        *,
        before_seq: int | None = None,
        after_seq: int | None = None,
        limit: int = 100,
    ) -> list[Event]:
        """Read one ascending scrollback page using exclusive sequence cursors.

        An unbounded query returns the latest page. A before-only query first
        selects the nearest preceding rows, then restores ascending order.
        """
        if limit <= 0:
            return []

        if after_seq is not None:
            clauses = ["channel_id = ?", "seq > ?"]
            params: list[Any] = [channel_id, after_seq]
            if before_seq is not None:
                clauses.append("seq < ?")
                params.append(before_seq)
            rows = self.conn.execute(
                f"SELECT * FROM events WHERE {' AND '.join(clauses)} ORDER BY seq ASC LIMIT ?",
                [*params, limit],
            )
            return [_event(row) for row in rows]

        if before_seq is not None:
            rows = list(self.conn.execute(
                """SELECT * FROM events WHERE channel_id = ? AND seq < ?
                   ORDER BY seq DESC LIMIT ?""",
                (channel_id, before_seq, limit),
            ))
            rows.reverse()
            return [_event(row) for row in rows]

        rows = list(self.conn.execute(
            "SELECT * FROM events WHERE channel_id = ? ORDER BY seq DESC LIMIT ?",
            (channel_id, limit),
        ))
        rows.reverse()
        return [_event(row) for row in rows]

    def get_event(self, channel_id: str, seq: int) -> Event:
        row = self.conn.execute(
            "SELECT * FROM events WHERE channel_id = ? AND seq = ?", (channel_id, seq),
        ).fetchone()
        if row is None:
            raise KeyError((channel_id, seq))
        return _event(row)

    def event_head(self) -> int:
        """Current durable cursor, including ids retained after log compaction."""
        return self.conn.execute(
            "SELECT max(COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'events'), 0), "
            "COALESCE((SELECT max(id) FROM events), 0))"
        ).fetchone()[0]

    def replay(self, last_id: int, channel_ids: list[str], limit: int) -> list[Event]:
        if not channel_ids or limit <= 0:
            return []
        placeholders = ",".join("?" for _ in channel_ids)
        rows = self.conn.execute(
            f"SELECT * FROM events WHERE id > ? AND channel_id IN ({placeholders}) ORDER BY id ASC LIMIT ?",
            [last_id, *channel_ids, limit],
        )
        return [_event(row) for row in rows]

    def enqueue(
        self,
        channel_id: str,
        event_seq: int,
        agent_id: str | None = None,
        wait_for: list[str] | None = None,
        state: str = "awaiting_agent",
        task_owner_id: str | None = None,
    ) -> QueueItem:
        with self.transaction():
            cursor = self.conn.execute(
                """INSERT INTO dispatch_queue
                   (channel_id, event_seq, agent_id, wait_for, state, created_at, task_owner_id)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (channel_id, event_seq, agent_id, _dump(wait_for or []), state, utc_now(), task_owner_id),
            )
            row = self.conn.execute(
                "SELECT * FROM dispatch_queue WHERE queue_id = ?", (cursor.lastrowid,),
            ).fetchone()
            return _queue_item(row)

    def queue(
        self, channel_id: str | None = None, state: str | None = None,
        event_seq: int | None = None,
    ) -> list[QueueItem]:
        clauses: list[str] = []
        params: list[Any] = []
        if channel_id is not None:
            clauses.append("channel_id = ?")
            params.append(channel_id)
        if state is not None:
            clauses.append("state = ?")
            params.append(state)
        if event_seq is not None:
            clauses.append("event_seq = ?")
            params.append(event_seq)
        where = f" WHERE {' AND '.join(clauses)}" if clauses else ""
        rows = self.conn.execute(
            f"SELECT * FROM dispatch_queue{where} ORDER BY created_at, queue_id", params,
        )
        return [_queue_item(row) for row in rows]

    def get_queue_item(self, queue_id: int) -> QueueItem:
        row = self.conn.execute(
            "SELECT * FROM dispatch_queue WHERE queue_id = ?", (queue_id,),
        ).fetchone()
        if row is None:
            raise KeyError(queue_id)
        return _queue_item(row)

    def update_queue(
        self,
        queue_id: int,
        *,
        state: str | None = None,
        agent_id: str | None | object = _UNSET,
        wait_for: list[str] | None = None,
    ) -> None:
        updates: dict[str, Any] = {}
        if state is not None:
            updates["state"] = state
        if agent_id is not _UNSET:
            updates["agent_id"] = agent_id
        if wait_for is not None:
            updates["wait_for"] = _dump(wait_for)
        with self.transaction():
            if not updates:
                if self.conn.execute("SELECT 1 FROM dispatch_queue WHERE queue_id = ?", (queue_id,)).fetchone() is None:
                    raise KeyError(queue_id)
                return
            assignments = ", ".join(f"{column} = ?" for column in updates)
            values = [updates[column] for column in updates]
            cursor = self.conn.execute(
                f"UPDATE dispatch_queue SET {assignments} WHERE queue_id = ?",
                [*values, queue_id],
            )
            if cursor.rowcount == 0:
                raise KeyError(queue_id)

    def create_run(self, run: Run) -> bool:
        with self.transaction():
            cursor = self.conn.execute(
                """INSERT INTO runs (
                       run_id, channel_id, agent_id, trigger_seq, delta_start_seq,
                       delta_end_seq, session_mode, harness, harness_session_id,
                       cwd, pgid, status, error, exit_code, started_at, ended_at,
                       tokens_in, tokens_out, duration_ms, tokens_cached_in,
                       tokens_cache_creation, tokens_reasoning, tokens_total,
                       model_context_window, context_tokens, task_owner_id, ownership_version
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(channel_id, trigger_seq, agent_id) DO NOTHING""",
                (
                    run.run_id, run.channel_id, run.agent_id, run.trigger_seq,
                    run.delta_start_seq, run.delta_end_seq, run.session_mode,
                    run.harness, run.harness_session_id, run.cwd, run.pgid,
                    run.status, _dump(run.error) if isinstance(run.error, dict) else run.error,
                    run.exit_code, run.started_at,
                    run.ended_at, run.tokens_in, run.tokens_out, run.duration_ms,
                    run.tokens_cached_in, run.tokens_cache_creation,
                    run.tokens_reasoning, run.tokens_total, run.model_context_window,
                    run.context_tokens, run.task_owner_id, run.ownership_version,
                ),
            )
            return cursor.rowcount == 1

    def get_run(self, run_id: str) -> Run:
        row = self.conn.execute("SELECT * FROM runs WHERE run_id = ?", (run_id,)).fetchone()
        if row is None:
            raise KeyError(run_id)
        return _run(row)

    def latest_ended_runs(self, agent_id: str) -> list[Run]:
        """An agent's latest run for each way a run can end, latest first."""
        rows = [row for status in ("completed", "failed", "cancelled") for row in self.conn.execute(
            """SELECT * FROM runs WHERE agent_id = ? AND status = ?
               ORDER BY COALESCE(ended_at, started_at, '') DESC, run_id DESC LIMIT 1""", (agent_id, status))]
        return sorted(map(_run, rows), key=lambda run: (run.ended_at or run.started_at or "", run.run_id), reverse=True)

    def list_runs(self, channel_id: str | None = None, active_only: bool = False, *,
                  agent_id: str | None = None, status: str | None = None,
                  limit: int | None = None, newest_first: bool = False) -> list[Run]:
        clauses: list[str] = []
        params: list[Any] = []
        if channel_id is not None:
            clauses.append("channel_id = ?")
            params.append(channel_id)
        if agent_id is not None:
            clauses.append("agent_id = ?")
            params.append(agent_id)
        if status not in (None, "active", "terminal"):
            raise WorkspaceError("run status filter must be active or terminal")
        if active_only or status == "active":
            clauses.append("status NOT IN ('completed', 'failed', 'cancelled')")
        elif status == "terminal":
            clauses.append("status IN ('completed', 'failed', 'cancelled')")
        where = f" WHERE {' AND '.join(clauses)}" if clauses else ""
        if limit is not None and limit <= 0:
            return []
        suffix = " LIMIT ?" if limit is not None else ""
        if limit is not None:
            params.append(limit)
        direction = "DESC" if newest_first else "ASC"
        rows = self.conn.execute(
            f"SELECT * FROM runs{where} ORDER BY started_at {direction}, run_id {direction}{suffix}", params,
        )
        return [_run(row) for row in rows]

    def finished_work(self, human_id: str, *, run_id: str | None = None,
                      include_reviewed: bool = False) -> list[dict[str, Any]]:
        """One entry per terminal ordinary human-started run in a visible, open conversation.

        New runs record the ordinary human delivery at dispatch (even in a mixed
        coalesced batch). For older runs, only a direct human message trigger
        qualifies; a human chain root alone does not make a follow-up human-started.
        """
        rows = self.conn.execute(
            """
            SELECT r.run_id, r.channel_id, c.name AS channel_name, c.kind AS channel_kind,
                   r.agent_id, a.handle AS agent_handle, r.status,
                   COALESCE(r.ended_at, terminal.ts) AS ended_at,
                   terminal.seq AS terminal_seq, terminal.payload AS terminal_payload,
                   CASE WHEN json_type(queued.payload, '$.inbox_trigger_seq') IS NOT NULL
                        THEN json_extract(queued.payload, '$.inbox_trigger_seq')
                        WHEN trigger.kind = 'message' AND trigger.author_kind = 'human'
                             AND trigger.author_id = :human_id
                             AND json_extract(trigger.payload, '$.skill') IS NULL
                        THEN trigger.seq END AS human_seq
            FROM runs r
            JOIN channels c ON c.channel_id = r.channel_id
            JOIN channel_members m ON m.channel_id = c.channel_id
                AND m.member_kind = 'human' AND m.member_id = :human_id
            JOIN agents a ON a.agent_id = r.agent_id
            JOIN events trigger ON trigger.channel_id = r.channel_id AND trigger.seq = r.trigger_seq
            JOIN events terminal ON terminal.run_id = r.run_id AND terminal.kind = 'run_status'
                AND json_extract(terminal.payload, '$.status') IN ('completed', 'failed', 'cancelled')
            LEFT JOIN events queued ON queued.id = (
                SELECT id FROM events WHERE run_id = r.run_id AND kind = 'run_status'
                    AND json_extract(payload, '$.status') = 'queued' ORDER BY id LIMIT 1
            )
            LEFT JOIN finished_work_reviews review ON review.run_id = r.run_id AND review.human_id = :human_id
            WHERE c.archived_at IS NULL AND c.everything = 0 AND r.status IN ('completed', 'failed', 'cancelled')
                AND (:run_id IS NULL OR r.run_id = :run_id)
                AND (:include_reviewed OR review.run_id IS NULL)
                AND human_seq IS NOT NULL
            ORDER BY ended_at DESC, terminal.id DESC
            """, {"human_id": human_id, "run_id": run_id, "include_reviewed": include_reviewed},
        )
        items = []
        for row in rows:
            payload = _load(row["terminal_payload"])
            anchor_seq = row["terminal_seq"]
            has_reply = False
            if row["status"] == "completed":
                final_seq = payload.get("final_seq")
                if "final_seq" not in payload:
                    # Older timelines have inline replies rather than a final_seq.
                    final = self.conn.execute(
                        """SELECT seq FROM events WHERE run_id = ? AND kind = 'message'
                           AND author_kind = 'agent' AND COALESCE(json_extract(payload, '$.phase'), '') != 'commentary'
                           ORDER BY seq DESC LIMIT 1""", (row["run_id"],),
                    ).fetchone()
                    final_seq = final["seq"] if final else None
                has_reply = final_seq is not None
                anchor_seq = final_seq if has_reply else row["human_seq"]
            items.append({
                "run_id": row["run_id"], "channel_id": row["channel_id"],
                "channel_name": row["channel_name"], "channel_kind": row["channel_kind"],
                "agent_id": row["agent_id"], "agent_handle": row["agent_handle"],
                "status": row["status"], "ended_at": row["ended_at"],
                "anchor_seq": anchor_seq, "has_reply": has_reply,
            })
        return items

    def mark_finished_work_reviewed(self, human_id: str, run_id: str) -> None:
        with self.transaction():
            if not self.finished_work(human_id, run_id=run_id, include_reviewed=True):
                raise KeyError(run_id)
            self.conn.execute(
                """INSERT INTO finished_work_reviews(human_id, run_id, reviewed_at)
                   VALUES (?, ?, ?) ON CONFLICT(human_id, run_id) DO NOTHING""",
                (human_id, run_id, utc_now()),
            )

    def update_run(self, run_id: str, **allowed_fields: Any) -> None:
        unknown = set(allowed_fields) - _RUN_UPDATE_FIELDS
        if unknown:
            raise ValueError(f"run fields cannot be updated: {', '.join(sorted(unknown))}")
        with self.transaction():
            if "error" in allowed_fields and isinstance(allowed_fields["error"], dict):
                allowed_fields["error"] = _dump(allowed_fields["error"])
            if not allowed_fields:
                if self.conn.execute("SELECT 1 FROM runs WHERE run_id = ?", (run_id,)).fetchone() is None:
                    raise KeyError(run_id)
                return
            assignments = ", ".join(f"{field} = ?" for field in allowed_fields)
            cursor = self.conn.execute(
                f"UPDATE runs SET {assignments} WHERE run_id = ?",
                [*allowed_fields.values(), run_id],
            )
            if cursor.rowcount == 0:
                raise KeyError(run_id)

    def get_session(self, agent_id: str, channel_id: str) -> Session | None:
        row = self.conn.execute(
            "SELECT * FROM agent_sessions WHERE agent_id = ? AND channel_id = ?",
            (agent_id, channel_id),
        ).fetchone()
        return None if row is None else _session(row)

    def put_session(self, session: Session) -> None:
        with self.transaction():
            self.conn.execute(
                """INSERT INTO agent_sessions (
                       agent_id, channel_id, harness, harness_session_id, cwd,
                       last_seen_seq, config_fingerprint, last_run_status, last_used_at
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(agent_id, channel_id) DO UPDATE SET
                       harness=excluded.harness,
                       harness_session_id=excluded.harness_session_id,
                       cwd=excluded.cwd, last_seen_seq=excluded.last_seen_seq,
                       config_fingerprint=excluded.config_fingerprint,
                       last_run_status=excluded.last_run_status,
                       last_used_at=excluded.last_used_at""",
                (
                    session.agent_id, session.channel_id, session.harness,
                    session.harness_session_id, session.cwd, session.last_seen_seq,
                    session.config_fingerprint, session.last_run_status,
                    session.last_used_at,
                ),
            )

    def set_checkpoint_counter(self, channel_id: str, value: int) -> None:
        with self.transaction():
            cursor = self.conn.execute(
                "UPDATE channels SET rendered_chars_since_checkpoint = ? WHERE channel_id = ?",
                (value, channel_id),
            )
            if cursor.rowcount == 0:
                raise KeyError(channel_id)

    def put_attachment(self, attachment: Attachment) -> None:
        with self.transaction():
            self.conn.execute(
                """INSERT INTO attachments (
                       attachment_id, channel_id, filename, media_type, size_bytes,
                       sha256, path, message_seq, created_at
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    attachment.attachment_id, attachment.channel_id, attachment.filename,
                    attachment.media_type, attachment.size_bytes, attachment.sha256,
                    attachment.path, attachment.message_seq, attachment.created_at,
                ),
            )

    def get_attachment(self, attachment_id: str) -> Attachment:
        row = self.conn.execute(
            "SELECT * FROM attachments WHERE attachment_id = ?", (attachment_id,),
        ).fetchone()
        if row is None:
            raise KeyError(attachment_id)
        return _attachment(row)

    def bind_attachment(self, attachment_id: str, message_seq: int) -> None:
        with self.transaction():
            cursor = self.conn.execute(
                """UPDATE attachments SET message_seq = ?
                   WHERE attachment_id = ? AND message_seq IS NULL""",
                (message_seq, attachment_id),
            )
            if cursor.rowcount == 0:
                raise WorkspaceError("attachment is missing or already sent")

    def message_attachments(self, channel_id: str, seqs: list[int]) -> list[Attachment]:
        if not seqs:
            return []
        placeholders = ",".join("?" for _ in seqs)
        rows = self.conn.execute(
            f"""SELECT * FROM attachments
                WHERE channel_id = ? AND message_seq IN ({placeholders})
                ORDER BY message_seq, created_at, attachment_id""",
            [channel_id, *seqs],
        )
        return [_attachment(row) for row in rows]

    def delete_attachment(self, attachment_id: str) -> None:
        with self.transaction():
            cursor = self.conn.execute(
                "DELETE FROM attachments WHERE attachment_id = ? AND message_seq IS NULL",
                (attachment_id,),
            )
            if cursor.rowcount == 0:
                self.get_attachment(attachment_id)
                raise WorkspaceError("a sent attachment cannot be deleted")

    def attachment_channel_bytes(self, channel_id: str) -> int:
        return self.conn.execute("SELECT COALESCE(sum(size_bytes), 0) FROM attachments WHERE channel_id = ?",
                                 (channel_id,)).fetchone()[0]

    def expired_unsent_attachments(self, cutoff: str) -> list[Attachment]:
        return [_attachment(row) for row in self.conn.execute(
            "SELECT * FROM attachments WHERE message_seq IS NULL AND created_at < ? ORDER BY created_at",
            (cutoff,),
        )]

    def set_read_cursor(self, channel_id: str, human_id: str, seq: int) -> int:
        with self.transaction():
            channel = self.get_channel(channel_id)
            if isinstance(seq, bool) or not isinstance(seq, int) or seq < 0 or seq >= channel.next_seq:
                raise WorkspaceError("read sequence is outside the channel")
            if not self.conn.execute(
                "SELECT 1 FROM channel_members WHERE channel_id = ? AND member_kind = 'human' AND member_id = ?",
                (channel_id, human_id),
            ).fetchone():
                raise WorkspaceError("human is not a channel member")
            self.conn.execute(
                """INSERT INTO read_cursors(channel_id, human_id, seq) VALUES (?, ?, ?)
                   ON CONFLICT(channel_id, human_id) DO UPDATE SET seq = max(read_cursors.seq, excluded.seq)""",
                (channel_id, human_id, seq),
            )
            return self.conn.execute("SELECT seq FROM read_cursors WHERE channel_id = ? AND human_id = ?",
                                     (channel_id, human_id)).fetchone()[0]

    def read_seq(self, channel_id: str, human_id: str) -> int:
        row = self.conn.execute("SELECT seq FROM read_cursors WHERE channel_id = ? AND human_id = ?",
                                (channel_id, human_id)).fetchone()
        return row["seq"] if row else 0

    def final_reply(self, run_id: str) -> Event | None:
        """The message a completed run ended with, as its terminal run_status recorded it."""
        row = self.conn.execute(
            """SELECT reply.* FROM events AS status
               JOIN events AS reply ON reply.channel_id = status.channel_id
                   AND reply.seq = json_extract(status.payload, '$.final_seq')
               WHERE status.run_id = ? AND status.kind = 'run_status'
               ORDER BY status.id DESC LIMIT 1""", (run_id,),
        ).fetchone()
        return _event(row) if row else None

    def channel_summary(self, channel_id: str, human_id: str) -> dict[str, Any]:
        channel = self.get_channel(channel_id)
        members = self.members(channel_id)
        cursor = self.conn.execute("SELECT seq FROM read_cursors WHERE channel_id = ? AND human_id = ?",
                                   (channel_id, human_id)).fetchone()
        read_seq = cursor[0] if cursor else 0
        unread = self.conn.execute(
            """SELECT count(*) FROM events AS e WHERE e.channel_id = ? AND e.seq > ?
               AND e.kind = 'message' AND NOT (e.author_kind = 'human' AND e.author_id = ?)
               AND EXISTS (SELECT 1 FROM search_fts AS f WHERE f.rowid = e.id)""",
            (channel_id, read_seq, human_id),
        ).fetchone()[0]
        last = self.conn.execute("SELECT ts FROM events WHERE channel_id = ? ORDER BY seq DESC LIMIT 1",
                                 (channel_id,)).fetchone()
        preview = None
        for row in self.conn.execute(
            "SELECT id, seq, kind, author_id FROM events WHERE channel_id = ? AND kind IN ('message', 'tool_call') ORDER BY seq DESC",
            (channel_id,),
        ):
            indexed = self.conn.execute("SELECT text FROM search_fts WHERE rowid = ?", (row["id"],)).fetchone()
            if indexed is None:
                continue
            preview = {"seq": row["seq"], "kind": row["kind"], "author_id": row["author_id"],
                       "text_excerpt": indexed["text"][:160]}
            break
        active_runs = [
            {"run_id": r["run_id"], "agent_id": r["agent_id"], "status": r["status"],
             "started_at": r["started_at"]}
            for r in self.conn.execute(
                """SELECT run_id, agent_id, status, started_at FROM runs WHERE channel_id = ?
                   AND status NOT IN ('completed', 'failed', 'cancelled') ORDER BY started_at, run_id""",
                (channel_id,),
            )
        ]
        return {**asdict(channel), **self.routing_state(channel_id), "members": members, "last_activity_at": last["ts"] if last else channel.created_at,
                "preview": preview, "unread_count": unread, "active_runs": active_runs}

    def list_channel_summaries(self, human_id: str) -> list[dict[str, Any]]:
        return [self.channel_summary(channel.channel_id, human_id)
                for channel in self.list_channels(human_id)]

    def put_harness_limits(self, harness: str, snapshot: dict[str, Any]) -> None:
        with self.transaction():
            self.conn.execute(
                """INSERT INTO harness_limits(harness, snapshot, updated_at) VALUES (?, ?, ?)
                   ON CONFLICT(harness) DO UPDATE SET snapshot = excluded.snapshot, updated_at = excluded.updated_at""",
                (harness, _dump(snapshot), utc_now()),
            )

    def get_harness_limits(self, harness: str) -> dict[str, Any] | None:
        row = self.conn.execute("SELECT snapshot FROM harness_limits WHERE harness = ?", (harness,)).fetchone()
        return _load(row["snapshot"]) if row else None

    def usage(self, group_by: str = "agent", since: str | None = None) -> list[dict[str, Any]]:
        if group_by not in {"agent", "channel", "day"}:
            raise WorkspaceError("usage group_by must be agent, channel, or day")
        if since is not None:
            try:
                if len(since) == 10:
                    parsed = datetime.combine(date.fromisoformat(since), datetime.min.time(), timezone.utc)
                else:
                    parsed = datetime.fromisoformat(since.replace("Z", "+00:00"))
                    if parsed.tzinfo is None:
                        parsed = parsed.replace(tzinfo=timezone.utc)
                    parsed = parsed.astimezone(timezone.utc)
                since = parsed.isoformat()
            except (ValueError, TypeError, AttributeError) as exc:
                raise WorkspaceError("since must be an ISO date or timestamp") from exc
        expr = {"agent": "agent_id", "channel": "channel_id", "day": "date(started_at)"}[group_by]
        predicates = []
        if group_by == "day":
            predicates.append("started_at IS NOT NULL")
        if since is not None:
            predicates.append("julianday(started_at) >= julianday(?)")
        where = "WHERE " + " AND ".join(predicates) if predicates else ""
        rows = self.conn.execute(
            f"""SELECT {expr} AS key, count(*) AS run_count, sum(tokens_in) AS tokens_in,
                sum(tokens_out) AS tokens_out, sum(tokens_cached_in) AS tokens_cached_in,
                sum(tokens_cache_creation) AS tokens_cache_creation,
                sum(tokens_reasoning) AS tokens_reasoning, sum(tokens_total) AS tokens_total
                FROM runs {where} GROUP BY {expr} ORDER BY key""",
            (since,) if since is not None else (),
        )
        return [{group_by: row["key"], **{key: row[key] for key in row.keys() if key != "key"}} for row in rows]

    def get_human_profile(self, human_id: str = "local") -> dict[str, str]:
        row = self.conn.execute("SELECT display_name FROM human_profiles WHERE human_id = ?", (human_id,)).fetchone()
        return {"human_id": human_id, "display_name": row["display_name"] if row else "You"}

    def _message_deleted(self, channel_id: str, seq: int, *, through_seq: int | None = None) -> bool:
        # Edits are patches: a text-only edit does not undo a prior deletion.
        # Search rebuilds replay the log, so use the state at the indexed event.
        row = self.conn.execute(
            """SELECT json_extract(payload, '$.deleted') FROM events
               WHERE channel_id = ? AND kind = 'message_edit'
                 AND json_extract(payload, '$.target_seq') = ?
                 AND json_type(payload, '$.deleted') IS NOT NULL
                 AND seq <= COALESCE(?, seq)
               ORDER BY seq DESC LIMIT 1""",
            (channel_id, seq, through_seq),
        ).fetchone()
        return bool(row and row[0])

    def set_message_saved(self, human_id: str, channel_id: str, seq: int, saved: bool) -> None:
        """Idempotently change an owner bookmark, without changing the event log."""
        with self.transaction():
            if not self.conn.execute(
                """SELECT 1 FROM channel_members WHERE channel_id = ?
                   AND member_kind = 'human' AND member_id = ?""", (channel_id, human_id),
            ).fetchone():
                raise KeyError(channel_id)
            if saved:
                event = self.get_event(channel_id, seq)
                if (event.kind != "message" or event.author_kind not in {"human", "agent"}
                        or self._message_deleted(channel_id, seq)):
                    raise KeyError((channel_id, seq))
                self.conn.execute(
                    """INSERT INTO saved_messages(human_id, channel_id, message_seq, saved_at)
                       VALUES (?, ?, ?, ?) ON CONFLICT(human_id, channel_id, message_seq) DO NOTHING""",
                    (human_id, channel_id, seq, utc_now()),
                )
            else:
                self.conn.execute(
                    "DELETE FROM saved_messages WHERE human_id = ? AND channel_id = ? AND message_seq = ?",
                    (human_id, channel_id, seq),
                )

    def saved_messages(self, human_id: str) -> list[dict[str, Any]]:
        """Resolve current text and access at read time, not from a cached excerpt."""
        rows = self.conn.execute(
            """SELECT s.channel_id, s.message_seq AS seq, s.saved_at, c.name AS channel_name,
                      c.kind AS channel_kind, c.archived_at, e.author_kind, e.author_id,
                      CASE WHEN e.author_kind = 'agent'
                           THEN COALESCE(a.handle, json_extract(e.payload, '$.author_handle'), e.author_id)
                           ELSE COALESCE(h.display_name, 'You') END AS author_name,
                      substr(COALESCE(
                          (SELECT json_extract(edit.payload, '$.text') FROM events AS edit
                           WHERE edit.channel_id = e.channel_id AND edit.kind = 'message_edit'
                             AND json_extract(edit.payload, '$.target_seq') = e.seq
                             AND json_type(edit.payload, '$.text') IS NOT NULL
                           ORDER BY edit.seq DESC LIMIT 1),
                          json_extract(e.payload, '$.text'), ''), 1, 240) AS text_excerpt
               FROM saved_messages AS s
               JOIN channel_members AS m ON m.channel_id = s.channel_id
                   AND m.member_kind = 'human' AND m.member_id = s.human_id
               JOIN channels AS c ON c.channel_id = s.channel_id
               JOIN events AS e ON e.channel_id = s.channel_id AND e.seq = s.message_seq
               LEFT JOIN agents AS a ON e.author_kind = 'agent' AND a.agent_id = e.author_id
               LEFT JOIN human_profiles AS h ON e.author_kind = 'human' AND h.human_id = e.author_id
               WHERE s.human_id = ? AND e.kind = 'message' AND e.author_kind IN ('human', 'agent')
                 AND NOT COALESCE(
                     (SELECT json_extract(edit.payload, '$.deleted') FROM events AS edit
                      WHERE edit.channel_id = e.channel_id AND edit.kind = 'message_edit'
                        AND json_extract(edit.payload, '$.target_seq') = e.seq
                        AND json_type(edit.payload, '$.deleted') IS NOT NULL
                      ORDER BY edit.seq DESC LIMIT 1), 0)
               ORDER BY s.saved_at DESC, e.id DESC""",
            (human_id,),
        )
        return [dict(row) for row in rows]

    def everything_channel(self) -> Channel | None:
        row = self.conn.execute("SELECT * FROM channels WHERE everything = 1").fetchone()
        return _channel(row) if row else None

    def everything_connections(self) -> dict[str, dict[str, Any]]:
        """Channels the Everything agent may use, by channel ID, in connection order."""
        return {row["channel_id"]: dict(row) for row in self.conn.execute(
            """SELECT e.* FROM everything_channels AS e JOIN channels AS c ON c.channel_id = e.channel_id
               WHERE c.archived_at IS NULL ORDER BY e.connected_at, e.channel_id""")}

    def connect_everything(self, channel_id: str, purpose: str = "") -> bool:
        with self.transaction():
            self.get_channel(channel_id)
            return self.conn.execute(
                """INSERT INTO everything_channels(channel_id, connected_at, purpose) VALUES (?, ?, ?)
                   ON CONFLICT(channel_id) DO NOTHING""", (channel_id, utc_now(), purpose)).rowcount == 1

    def disconnect_everything(self, channel_id: str) -> bool:
        with self.transaction():
            return self.conn.execute("DELETE FROM everything_channels WHERE channel_id = ?",
                                     (channel_id,)).rowcount == 1

    def update_everything_channel(self, channel_id: str, **fields: Any) -> None:
        self._update_everything("everything_channels", "channel_id", channel_id, fields, frozenset({
            "purpose", "summary", "summary_status", "summary_error", "summary_through_seq", "summary_updated_at"}))

    def put_everything_task(self, task: dict[str, Any]) -> dict[str, Any]:
        now = utc_now()
        with self.transaction():
            self.conn.execute(
                """INSERT INTO everything_tasks(task_id, source_seq, channel_id, agent_id, title, prompt,
                                                status, depth, focus_mode, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)""",
                (task["task_id"], task["source_seq"], task["channel_id"], task.get("agent_id"),
                 task["title"], task["prompt"], task["depth"], task.get("focus_mode"), now, now))
        return self.get_everything_task(task["task_id"])

    def get_everything_task(self, task_id: str) -> dict[str, Any]:
        row = self.conn.execute("SELECT * FROM everything_tasks WHERE task_id = ?", (task_id,)).fetchone()
        if row is None:
            raise KeyError(task_id)
        return dict(row)

    def everything_tasks(self, *, channel_id: str | None = None, chain_id: int | None = None,
                         open_only: bool = False, limit: int | None = None) -> list[dict[str, Any]]:
        """Delegated tasks, newest first."""
        clauses, params = [], []
        if channel_id is not None:
            clauses.append("channel_id = ?")
            params.append(channel_id)
        if chain_id is not None:
            clauses.append("(chain_id = ? OR carrier_chain_id = ?)")
            params += [chain_id, chain_id]
        if open_only:
            clauses.append("status IN ('pending', 'running')")
        where = f" WHERE {' AND '.join(clauses)}" if clauses else ""
        suffix = ""
        if limit is not None:
            suffix = " LIMIT ?"
            params.append(limit)
        return [dict(row) for row in self.conn.execute(
            f"SELECT * FROM everything_tasks{where} ORDER BY created_at DESC, task_id DESC{suffix}", params)]

    def update_everything_task(self, task_id: str, **fields: Any) -> dict[str, Any]:
        self._update_everything("everything_tasks", "task_id", task_id, {**fields, "updated_at": utc_now()},
                                frozenset({"agent_id", "prompt", "status", "error", "chain_id", "carrier_chain_id",
                                           "message_seq", "reported_seq", "depth", "focus_mode",
                                           "looked_at", "looked_seq", "looks", "updated_at"}))
        return self.get_everything_task(task_id)

    def put_everything_check(self, note: str, due_at: str, depth: int, task_id: str | None = None) -> None:
        """Schedule a check-up. A task keeps only its latest one."""
        with self.transaction():
            if task_id is not None:
                self.delete_everything_checks(task_id=task_id)
            self.conn.execute(
                """INSERT INTO everything_checks(check_id, task_id, note, due_at, depth, created_at)
                   VALUES (?, ?, ?, ?, ?, ?)""", (new_id(), task_id, note, due_at, depth, utc_now()))

    def everything_checks(self) -> list[dict[str, Any]]:
        """Scheduled check-ups, soonest first."""
        return [dict(row) for row in self.conn.execute(
            "SELECT * FROM everything_checks ORDER BY due_at, check_id")]

    def delete_everything_checks(self, *, check_id: str | None = None, task_id: str | None = None) -> None:
        """Drop one check-up, a task's, or, with neither given, all of them."""
        clause, params = ((" WHERE check_id = ?", (check_id,)) if check_id is not None
                          else (" WHERE task_id = ?", (task_id,)) if task_id is not None else ("", ()))
        with self.transaction():
            self.conn.execute(f"DELETE FROM everything_checks{clause}", params)

    @staticmethod
    def _everything_schedule(row: sqlite3.Row) -> dict[str, Any]:
        return {**dict(row), "days": json.loads(row["days"]), "paused": bool(row["paused"])}

    def everything_schedules(self) -> list[dict[str, Any]]:
        return [self._everything_schedule(row) for row in self.conn.execute(
            "SELECT * FROM everything_schedules ORDER BY created_at, schedule_id")]

    def get_everything_schedule(self, schedule_id: str) -> dict[str, Any]:
        row = self.conn.execute("SELECT * FROM everything_schedules WHERE schedule_id = ?", (schedule_id,)).fetchone()
        if row is None:
            raise KeyError(schedule_id)
        return self._everything_schedule(row)

    def put_everything_schedule(self, schedule: dict[str, Any]) -> None:
        with self.transaction():
            self.conn.execute(
                """INSERT INTO everything_schedules(schedule_id, title, prompt, days, time, paused, counts_from, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(schedule_id) DO UPDATE SET title = excluded.title, prompt = excluded.prompt,
                       days = excluded.days, time = excluded.time, paused = excluded.paused,
                       counts_from = excluded.counts_from""",
                (schedule["schedule_id"], schedule["title"], schedule["prompt"], json.dumps(schedule["days"]),
                 schedule["time"], int(schedule["paused"]), schedule["counts_from"], utc_now()))

    def started_everything_schedule(self, schedule_id: str, at: str) -> None:
        with self.transaction():
            self.conn.execute("UPDATE everything_schedules SET counts_from = ?, last_at = ? WHERE schedule_id = ?",
                              (at, at, schedule_id))

    def delete_everything_schedule(self, schedule_id: str) -> None:
        with self.transaction():
            if not self.conn.execute("DELETE FROM everything_schedules WHERE schedule_id = ?", (schedule_id,)).rowcount:
                raise KeyError(schedule_id)

    def _update_everything(self, table: str, key: str, value: str, fields: dict[str, Any],
                           allowed: frozenset[str]) -> None:
        if set(fields) - allowed:
            raise ValueError(f"fields cannot be updated: {', '.join(sorted(set(fields) - allowed))}")
        with self.transaction():
            assignments = ", ".join(f"{field} = ?" for field in fields)
            if not self.conn.execute(f"UPDATE {table} SET {assignments} WHERE {key} = ?",
                                     (*fields.values(), value)).rowcount:
                raise KeyError(value)

    def chain_is_active(self, channel_id: str, chain_id: int) -> bool:
        """Whether a chain still has a run in progress or a delivery waiting."""
        return self.conn.execute(
            """SELECT EXISTS (SELECT 1 FROM runs AS r JOIN events AS e
                              ON e.channel_id = r.channel_id AND e.seq = r.trigger_seq
                              WHERE r.channel_id = :channel AND e.chain_id = :chain
                                AND r.status NOT IN ('completed', 'failed', 'cancelled'))
                   OR EXISTS (SELECT 1 FROM dispatch_queue AS q JOIN events AS e
                              ON e.channel_id = q.channel_id AND e.seq = q.event_seq
                              WHERE q.channel_id = :channel AND e.chain_id = :chain
                                AND q.state IN ('awaiting_route', 'awaiting_agent'))""",
            {"channel": channel_id, "chain": chain_id}).fetchone()[0] == 1

    def chain_runs(self, channel_id: str, chain_id: int) -> list[Run]:
        return [_run(row) for row in self.conn.execute(
            """SELECT r.* FROM runs AS r JOIN events AS e ON e.channel_id = r.channel_id AND e.seq = r.trigger_seq
               WHERE r.channel_id = ? AND e.chain_id = ? ORDER BY r.trigger_seq, r.run_id""",
            (channel_id, chain_id))]

    def last_chain_message(self, channel_id: str, chain_id: int) -> Event | None:
        """The newest agent message in a chain."""
        row = self.conn.execute(
            """SELECT * FROM events WHERE channel_id = ? AND chain_id = ? AND kind = 'message'
               AND author_kind = 'agent' ORDER BY seq DESC LIMIT 1""", (channel_id, chain_id)).fetchone()
        return _event(row) if row else None

    def get_workspace_setting(self, key: str) -> Any:
        """Return a stored workspace preference, or None while the configured default applies."""
        row = self.conn.execute("SELECT value FROM workspace_settings WHERE key = ?", (key,)).fetchone()
        return json.loads(row["value"]) if row else None

    def set_workspace_setting(self, key: str, value: Any) -> None:
        with self.transaction():
            self.conn.execute(
                """INSERT INTO workspace_settings(key, value, updated_at) VALUES (?, ?, ?)
                   ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at""",
                (key, json.dumps(value, separators=(",", ":")), utc_now()),
            )

    def set_human_profile(self, human_id: str, display_name: str) -> dict[str, str]:
        if not display_name.strip():
            raise WorkspaceError("display name cannot be empty")
        with self.transaction():
            self.conn.execute(
                """INSERT INTO human_profiles(human_id, display_name) VALUES (?, ?)
                   ON CONFLICT(human_id) DO UPDATE SET display_name = excluded.display_name""",
                (human_id, display_name.strip()),
            )
        return self.get_human_profile(human_id)

    def search(self, q: str, *, channel_id: str | None = None,
               kinds: list[str] | None = None, limit: int = 50) -> dict[str, list[dict[str, Any]]]:
        if limit <= 0 or not q.strip():
            return {"channels": [], "agents": [], "messages": []}
        # Every word has to start a word of the message, in any order. Words in quotes stay together.
        terms = [f'"{quoted}"' if quoted else f'"{word}"*'
                 for quoted, word in re.findall(r'"([^"]+)"|([^\s"]+)', q)]
        if not terms:
            return {"channels": [], "agents": [], "messages": []}
        exact = '"' + " ".join(q.replace('"', " ").split()) + '"'
        params: list[Any] = [" ".join(terms)]
        clauses = ["search_fts MATCH ?"]
        if channel_id is not None:
            clauses.append("f.channel_id = ?")
            params.append(channel_id)
        if kinds is not None:
            if not kinds:
                return {"channels": [], "agents": [], "messages": []}
            clauses.append("f.kind IN (" + ",".join("?" for _ in kinds) + ")")
            params.extend(kinds)
        rows = self.conn.execute(
            f"""SELECT f.channel_id, CAST(f.seq AS INTEGER) AS seq, f.kind, f.text,
                e.author_id FROM search_fts AS f JOIN events AS e
                ON e.id = f.rowid
                WHERE {' AND '.join(clauses)}
                ORDER BY f.rowid IN (SELECT rowid FROM search_fts WHERE search_fts MATCH ?) DESC, e.id DESC LIMIT ?""",
            (*params, exact, limit),
        )
        messages = [dict(row) for row in rows]
        escaped = q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        term = f"%{escaped}%"
        channels = [dict(row) for row in self.conn.execute(
            "SELECT channel_id, name FROM channels WHERE name LIKE ? ESCAPE '\\' ORDER BY name LIMIT ?",
            (term, limit),
        )]
        agents = [dict(row) for row in self.conn.execute(
            "SELECT agent_id, handle, name FROM agents WHERE retired_at IS NULL AND (handle LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\') ORDER BY handle LIMIT ?",
            (term, term, limit),
        )]
        return {"channels": channels, "agents": agents, "messages": messages}
