"""HTTP and WebSocket API for local and paired workspace clients."""

from __future__ import annotations

import asyncio
import ipaddress
import json
import os
import secrets
import sqlite3
import time
from io import BytesIO
from collections.abc import Mapping
from contextlib import asynccontextmanager
from dataclasses import asdict, is_dataclass, replace
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlsplit

import anyio
from fastapi import FastAPI, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.encoders import jsonable_encoder
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from lgt import artefacts
from lgt.attachments import VIEWABLE_IMAGE_TYPES, AttachmentTooLarge
from lgt.check_ups import MAX_MINUTES, MIN_MINUTES
from lgt.connections import MAX_REQUEST_BYTES, MCP_PATH, ComposioError
from lgt.device_auth import DeviceAuth
from lgt.models import Agent, Attachment, Event, WorkspaceError, new_id, utc_now
from lgt.services import COMMANDS, template_catalog
from lgt.run_errors import duration_ms, failure_text, normalize_error


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class AgentCreate(_StrictModel):
    agent_id: str | None = Field(default=None, min_length=1)
    handle: str = Field(min_length=1)
    name: str = Field(min_length=1)
    description: str
    harness: str = Field(min_length=1)
    model: str = Field(min_length=1)
    reasoning_effort: str | None = None
    system_prompt: str
    allowed_tools: list[str] = Field(default_factory=list)
    default_cwd: str | None = None
    permission_mode: str = "bypass"
    avatar: dict[str, str] | None = None
    extra_args: list[str] = Field(default_factory=list)
    command: list[str] = Field(default_factory=list)


class AgentReplace(_StrictModel):
    handle: str = Field(min_length=1)
    name: str = Field(min_length=1)
    description: str
    harness: str = Field(min_length=1)
    model: str = Field(min_length=1)
    reasoning_effort: str | None = None
    system_prompt: str
    allowed_tools: list[str] = Field(default_factory=list)
    default_cwd: str | None = None
    permission_mode: str = "bypass"
    avatar: dict[str, str] | None = None
    extra_args: list[str] = Field(default_factory=list)
    command: list[str] = Field(default_factory=list)


class AgentInference(_StrictModel):
    model: str | None = Field(default=None, min_length=1)
    reasoning_effort: str | None = Field(default=None, min_length=1)

    @model_validator(mode="after")
    def require_update(self):
        if not self.model_fields_set:
            raise ValueError("model or reasoning_effort is required")
        if "model" in self.model_fields_set and self.model is None:
            raise ValueError("model cannot be null")
        return self


class ArtefactRename(_StrictModel):
    name: str = Field(min_length=1, max_length=255)


class ArtefactAttach(_StrictModel):
    path: str = Field(min_length=1)
    revision: str = Field(pattern=r"^[0-9a-f]{16}\.[0-9a-f]{64}$")


class ReadBody(_StrictModel):
    seq: int = Field(ge=0)


class ChannelPatch(_StrictModel):
    name: str | None = Field(default=None, min_length=1)
    allow_handoff: bool | None = None
    checkpoint_mode: Literal["deferred", "cli"] | None = None
    focus_mode: bool | None = None
    primary_agent_id: str | None = Field(default=None, min_length=1)

    @model_validator(mode="after")
    def require_change(self) -> ChannelPatch:
        if "primary_agent_id" in self.model_fields_set and self.primary_agent_id is None:
            raise ValueError("primary_agent_id cannot be null")
        if self.name is None and self.allow_handoff is None and self.primary_agent_id is None and self.focus_mode is None and self.checkpoint_mode is None:
            raise ValueError("provide name, allow_handoff, primary_agent_id, focus_mode or checkpoint_mode")
        return self


class BootstrapBody(_StrictModel):
    agent_templates: list[str]
    primary_agent_template: str = Field(min_length=1)
    cwd: str


class ProfilePatch(_StrictModel):
    display_name: str = Field(min_length=1, max_length=100)


class CheckpointSummarizerChoice(_StrictModel):
    harness: Literal["claude", "codex"]
    model: str | None = Field(default=None, min_length=1)


class WorkspaceSettingsPatch(_StrictModel):
    checkpoint_summarizer: CheckpointSummarizerChoice


class ConnectionKey(_StrictModel):
    key: str = Field(min_length=1, max_length=512, repr=False)


class ConnectionPatch(_StrictModel):
    access: Literal["read", "full"]


class FinishedWorkPatch(_StrictModel):
    enabled: bool


class EverythingSetup(_StrictModel):
    agent_id: str = Field(min_length=1)
    channel_ids: list[str] = Field(default_factory=list)
    alias: str = Field(default="chief", min_length=1, max_length=33)


class EverythingRuntime(_StrictModel):
    harness: Literal["codex", "claude", "gemini"]
    model: str = Field(min_length=1)
    reasoning_effort: str | None = Field(default=None, min_length=1)


class EverythingCheckUps(_StrictModel):
    enabled: bool
    every_minutes: int = Field(ge=MIN_MINUTES, le=MAX_MINUTES)


class EverythingPatch(_StrictModel):
    agent_id: str | None = Field(default=None, min_length=1)
    alias: str | None = Field(default=None, min_length=1, max_length=33)
    # Null goes back to the agent's own CLI and model.
    runtime: EverythingRuntime | None = None
    check_ups: EverythingCheckUps | None = None

    @model_validator(mode="after")
    def require_change(self) -> EverythingPatch:
        if (self.agent_id is None and self.alias is None and self.check_ups is None
                and "runtime" not in self.model_fields_set):
            raise ValueError("provide agent_id, alias, runtime or check_ups")
        return self


class EverythingSchedulePatch(_StrictModel):
    paused: bool


class EverythingNewAgent(_StrictModel):
    handle: str = Field(min_length=1)
    name: str = Field(min_length=1)
    description: str
    harness: Literal["codex", "claude", "gemini"]
    model: str = Field(min_length=1)
    system_prompt: str


class EverythingApproval(_StrictModel):
    """The user's edits; an omitted field keeps the suggestion, and an empty cwd uses a managed folder."""
    name: str | None = Field(default=None, min_length=1)
    cwd: str | None = None
    agent_ids: list[str] | None = None
    new_agents: list[EverythingNewAgent] | None = None
    primary: str | None = Field(default=None, min_length=1)


class DeviceName(_StrictModel):
    name: str = Field(min_length=1, max_length=100)


class CustomProbeBody(_StrictModel):
    command: list[str] = Field(min_length=1)
    extra_args: list[str] = Field(default_factory=list)


class ChannelCreate(_StrictModel):
    name: str = Field(min_length=1)
    kind: Literal["channel", "dm"] = "channel"
    agent_ids: list[str] | None = None
    primary_agent_id: str | None = Field(default=None, min_length=1)
    cwd: str | None = None


class MemberCreate(_StrictModel):
    agent_id: str = Field(min_length=1)


def _require_content(text: str, attachments: list[str] | None) -> None:
    if not text.strip() and not attachments:
        raise ValueError("provide text or attachments")


class SendMessageBody(_StrictModel):
    text: str = ""
    mentions: list[str] | None = None
    send_once_to: str | None = Field(default=None, min_length=1)
    # The Everything question this message answers.
    answers_seq: int | None = Field(default=None, gt=0)
    attachments: list[str] | None = None
    reply_to_seq: int | None = Field(default=None, gt=0)
    reply_selection: str | None = None

    @model_validator(mode="after")
    def require_content(self) -> SendMessageBody:
        _require_content(self.text, self.attachments)
        if self.reply_selection is not None and (self.reply_to_seq is None or not self.reply_selection.strip()):
            raise ValueError("reply_selection requires reply_to_seq and nonempty text")
        return self


class ReplyPreviewBody(_StrictModel):
    reply_to_seq: int = Field(gt=0)
    reply_selection: str | None = None


class SkillInvocationBody(_StrictModel):
    skill_id: str = Field(min_length=1)
    agent_id: str | None = Field(default=None, min_length=1)
    arguments: str = ""
    attachments: list[str] | None = None
    reply_to_seq: int | None = Field(default=None, gt=0)
    reply_selection: str | None = None

    @model_validator(mode="after")
    def validate_reply(self):
        if self.reply_selection is not None and (self.reply_to_seq is None or not self.reply_selection.strip()):
            raise ValueError("reply_selection requires reply_to_seq and nonempty text")
        return self


class ChannelCwdBody(_StrictModel):
    cwd: str | None = Field(description="An existing absolute directory, or null for a managed one.")


class CancelDeliveryBody(_StrictModel):
    agent_ids: list[str] | None = None


class SteerDeliveryBody(_StrictModel):
    agent_id: str | None = Field(default=None, min_length=1)


class EditMessageBody(_StrictModel):
    text: str | None = None
    deleted: bool | None = None

    @model_validator(mode="after")
    def require_change(self) -> EditMessageBody:
        if self.text is None and self.deleted is None:
            raise ValueError("provide text or deleted")
        return self


class _WSSendMessage(SendMessageBody):
    type: Literal["send_message"]
    channel_id: str = Field(min_length=1)


class _WSEditMessage(_StrictModel):
    type: Literal["edit_message"]
    channel_id: str = Field(min_length=1)
    target_seq: int = Field(gt=0)
    text: str | None = None
    deleted: bool | None = None

    @model_validator(mode="after")
    def require_change(self) -> _WSEditMessage:
        if self.text is None and self.deleted is None:
            raise ValueError("provide text or deleted")
        return self


class _WSCancelRun(_StrictModel):
    type: Literal["cancel_run"]
    run_id: str = Field(min_length=1)


class _WSNewContext(_StrictModel):
    type: Literal["new_context"]
    channel_id: str = Field(min_length=1)


class _WSCancelDelivery(_StrictModel):
    type: Literal["cancel_delivery"]
    channel_id: str = Field(min_length=1)
    target_seq: int = Field(gt=0)
    agent_ids: list[str] | None = None


_WS_COMMAND_MODELS: dict[str, type[BaseModel]] = {
    "send_message": _WSSendMessage,
    "edit_message": _WSEditMessage,
    "cancel_run": _WSCancelRun,
    "new_context": _WSNewContext,
    "cancel_delivery": _WSCancelDelivery,
}


def _plain(value: Any) -> Any:
    if isinstance(value, Event):
        return value.to_dict()
    if is_dataclass(value):
        return asdict(value)
    return jsonable_encoder(value)


def _attachment_payload(attachment: Attachment) -> dict[str, Any]:
    return {
        **attachment.summary(),
        "channel_id": attachment.channel_id,
        "sha256": attachment.sha256,
        "message_seq": attachment.message_seq,
        "created_at": attachment.created_at,
        "url": f"/attachments/{attachment.attachment_id}",
    }


def _error(code: str, message: str) -> dict[str, Any]:
    return {"error": {"code": code, "message": message}}


def _loopback_host(host: str | None) -> bool:
    if not host:
        return False
    host = host.strip().lower().rstrip(".")
    if host == "localhost":
        return True
    try:
        address = ipaddress.ip_address(host.strip("[]").split("%", 1)[0])
        if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
            return address.ipv4_mapped.is_loopback
        return address.is_loopback
    except ValueError:
        return False


def _authority_parts(authority: str, scheme: str, *, local_only: bool = True) -> tuple[str, int] | None:
    try:
        parsed = urlsplit(f"{scheme}://{authority}")
        if (
            parsed.username is not None
            or parsed.password is not None
            or parsed.path not in {"", "/"}
            or parsed.query
            or parsed.fragment
        ):
            return None
        host = parsed.hostname
        port = parsed.port
    except ValueError:
        return None
    if not host or (local_only and not _loopback_host(host)):
        return None
    normalized_scheme = {"ws": "http", "wss": "https"}.get(scheme, scheme)
    default_port = 443 if normalized_scheme == "https" else 80
    return host.lower().rstrip("."), port or default_port


def _scope_is_loopback(scope: Mapping[str, Any]) -> bool:
    client = scope.get("client")
    return isinstance(client, (tuple, list)) and bool(client) and _loopback_host(str(client[0]))


def _scope_has_approved_origin(
    scope: Mapping[str, Any], allowed_origins: tuple[str, ...] = (), *, remote: bool = False,
) -> bool:
    if not remote and not _scope_is_loopback(scope):
        return False

    headers = {
        key.decode("latin1").lower(): value.decode("latin1")
        for key, value in scope.get("headers", [])
    }
    request_scheme = str(scope.get("scheme", "http"))
    normalized_request_scheme = {"ws": "http", "wss": "https"}.get(
        request_scheme, request_scheme,
    )
    request_authority = headers.get("host")
    if request_authority is None:
        server = scope.get("server")
        if not isinstance(server, (tuple, list)) or len(server) < 2:
            return False
        host, port = str(server[0]), int(server[1])
        request_authority = f"[{host}]:{port}" if ":" in host else f"{host}:{port}"
    request_parts = _authority_parts(request_authority, normalized_request_scheme, local_only=not remote)
    if request_parts is None:
        return False

    origin = headers.get("origin")
    if origin is None:
        return headers.get("sec-fetch-site") not in {"cross-site", "same-site"}
    if origin in allowed_origins:
        return True

    try:
        parsed_origin = urlsplit(origin)
        if (
            parsed_origin.scheme not in {"http", "https"}
            or parsed_origin.path not in {"", "/"}
            or parsed_origin.query
            or parsed_origin.fragment
            or parsed_origin.username is not None
            or parsed_origin.password is not None
            or parsed_origin.hostname is None
        ):
            return False
        origin_scheme = parsed_origin.scheme
        origin_authority = parsed_origin.netloc
    except ValueError:
        return False

    if normalized_request_scheme != origin_scheme:
        return False
    origin_parts = _authority_parts(origin_authority, origin_scheme, local_only=not remote)
    return request_parts is not None and request_parts == origin_parts


def _event_payload(event: Any, store: Any = None) -> dict[str, Any]:
    if isinstance(event, Event):
        value = event.to_dict()
    elif isinstance(event, Mapping):
        value = dict(event)
    else:
        value = _plain(event)
    if store is not None and value.get("kind") == "run_status" and value.get("run_id"):
        payload = dict(value.get("payload", {}))
        if not {"agent_id", "started_at", "ended_at", "duration_ms"} <= payload.keys() or isinstance(payload.get("error"), str):
            run = store.get_run(value["run_id"])
            terminal = payload.get("status") in {"completed", "failed", "cancelled"}
            elapsed = run.duration_ms
            if elapsed is None and run.started_at and run.ended_at:
                elapsed = duration_ms(run.started_at, run.ended_at)
            payload.setdefault("agent_id", run.agent_id)
            payload.setdefault("started_at", run.started_at if payload.get("status") != "queued" else None)
            payload.setdefault("ended_at", run.ended_at if terminal else None)
            payload.setdefault("duration_ms", elapsed if terminal else None)
            if payload.get("error") or payload.get("status") == "failed":
                payload["error"] = normalize_error(payload.get("error") or run.error, run.exit_code)
                if payload.get("status") == "failed":
                    payload.setdefault("text", failure_text(run.harness, payload["error"], elapsed))
            value["payload"] = payload
    return value


def _event_id(message: Any) -> int | None:
    if not isinstance(message, Mapping) or message.get("type") != "event":
        return None
    event = message.get("event")
    if isinstance(event, Event):
        return event.id
    if isinstance(event, Mapping):
        event_id = event.get("id")
        return event_id if type(event_id) is int else None
    return None


def _snapshot_identifier(snapshot: Mapping[str, Any]) -> Any:
    return snapshot.get("id", snapshot.get("run_id"))


def _channel_ids_for_human(orch: Any) -> set[str]:
    return {
        channel.channel_id
        for channel in orch.store.list_channels(orch.human_id)
    }


def _refresh_bus_channels(orch: Any) -> None:
    orch.bus.update_channels(_channel_ids_for_human(orch))


def _require_channel(orch: Any, channel_id: str) -> Any:
    channel = orch.store.get_channel(channel_id)
    if not any(
        member.get("member_kind") == "human"
        and member.get("member_id") == orch.human_id
        for member in orch.store.members(channel_id)
    ):
        raise HTTPException(status_code=404, detail="Channel not found")
    return channel


def _http_error(status_code: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status_code, content=_error(code, message))


def _command_error(error: BaseException) -> dict[str, Any]:
    if isinstance(error, KeyError):
        return _error("not_found", "The requested workspace item was not found.")
    if isinstance(error, sqlite3.IntegrityError):
        return _error("conflict", "The workspace change conflicts with existing data.")
    if isinstance(error, (WorkspaceError, ValueError)):
        return _error("invalid_command", str(error))
    if isinstance(error, HTTPException):
        return _error("not_found" if error.status_code == 404 else "forbidden", str(error.detail))
    return _error("internal_error", "The workspace command failed.")


def create_app(orch: Any, *, manage_lifespan: bool = True, daemon: Any = None) -> FastAPI:
    """Create the API; remote listeners always require authenticated daemon mode."""
    remote = getattr(orch.settings, "listen_host", "127.0.0.1") != "127.0.0.1"
    if remote and daemon is None:
        raise ValueError("Remote access requires authenticated daemon mode.")
    device_auth = DeviceAuth()
    # Single-use, short-lived capabilities for isolated HTML documents only.
    # Never put the workspace bearer credential in an iframe URL.
    previews: dict[str, tuple[float, str, str, str, str]] = {}

    def authenticate(scope: Mapping[str, Any], token: Any) -> tuple[bool, str | None]:
        if (daemon is not None and _scope_is_loopback(scope) and isinstance(token, str)
                and secrets.compare_digest(token.encode(), daemon.token.encode())):
            return True, None
        device = device_auth.authenticate(orch.store, token)
        return False, device["device_id"] if device is not None else None

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        if manage_lifespan:
            await orch.start()
        try:
            yield
        finally:
            if manage_lifespan:
                await orch.close()

    app = FastAPI(lifespan=lifespan)
    app.state.orchestrator = orch

    @app.middleware("http")
    async def require_origin_and_credentials(request: Request, call_next):
        if request.method == "GET" and request.url.path.startswith("/artefact-preview/"):
            return await call_next(request)  # Exact capability validated by the route below.
        if request.url.path == MCP_PATH:
            # Agents' CLIs call this with a token for one run. No browser page may, whatever its origin.
            token = request.headers.get("authorization", "").removeprefix("Bearer ")
            if ("origin" in request.headers or not _scope_has_approved_origin(request.scope)
                    or not orch.connections.accepts(token)):
                # Not a 401: that would make a CLI look for a way to sign in.
                return _http_error(403, "forbidden", "This address only serves running agents.")
            return await call_next(request)
        allowed = getattr(orch.settings, "allowed_origins", ())
        if not _scope_has_approved_origin(request.scope, allowed, remote=remote):
            return _http_error(403, "forbidden_origin" if remote else "local_only", "This workspace accepts approved origins only.")
        origin = request.headers.get("origin")
        if request.method == "OPTIONS" and request.headers.get("access-control-request-method"):
            requested_method = request.headers["access-control-request-method"].upper()
            if requested_method not in {"GET", "POST", "PUT", "PATCH", "DELETE"}:
                return _http_error(403, "forbidden", "The requested method is not allowed.")
            requested_headers = request.headers.get("access-control-request-headers", "")
            headers = {item.strip().lower() for item in requested_headers.split(",") if item.strip()}
            if not headers.issubset({"content-type", "authorization"}):
                return _http_error(403, "forbidden", "The requested headers are not allowed.")
            response = Response(status_code=204)
            response.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, PATCH, DELETE"
            response.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
        else:
            supplied = request.headers.get("authorization", "")
            token = supplied[7:] if supplied.startswith("Bearer ") else None
            admin, device_id = authenticate(request.scope, token) if daemon is not None else (False, None)
            request.state.local_admin = admin
            request.state.device_id = device_id
            administration = request.url.path == "/shutdown" or request.url.path == "/devices" or request.url.path.startswith("/devices/") or request.url.path == "/connections/key"
            if daemon is not None and not admin and device_id is None:
                response = _http_error(401, "unauthorized", "A valid workspace token is required.")
            elif administration and daemon is not None and not admin:
                response = _http_error(403, "local_only", "Do this on the computer that runs the workspace.")
            else:
                response = await call_next(request)
        if origin is not None:
            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Vary"] = "Origin"
        return response

    @app.exception_handler(KeyError)
    async def handle_not_found(_: Request, error: KeyError):
        return _http_error(404, "not_found", "The requested workspace item was not found.")

    @app.exception_handler(sqlite3.IntegrityError)
    async def handle_conflict(_: Request, error: sqlite3.IntegrityError):
        return _http_error(409, "conflict", "The workspace change conflicts with existing data.")

    @app.exception_handler(AttachmentTooLarge)
    async def handle_too_large(_: Request, error: AttachmentTooLarge):
        return _http_error(413, "too_large", str(error))

    @app.exception_handler(artefacts.ArtefactChanged)
    async def handle_artefact_changed(_: Request, error: artefacts.ArtefactChanged):
        return _http_error(409, "artefact_changed", str(error))

    @app.exception_handler(WorkspaceError)
    async def handle_workspace_error(_: Request, error: WorkspaceError):
        return _http_error(400, "invalid_request", str(error))

    @app.exception_handler(ValueError)
    async def handle_value_error(_: Request, error: ValueError):
        return _http_error(400, "invalid_request", str(error))

    @app.get("/health")
    async def health():
        return {"status": "ok", "application": "lgt", "api_version": 1, "pid": os.getpid()}

    @app.get("/connection")
    async def connection(request: Request):
        return {"device_id": request.state.device_id, "local_admin": request.state.local_admin}

    @app.get("/devices")
    async def list_devices():
        if daemon is None:
            raise HTTPException(status_code=404, detail="Daemon mode is required.")
        return orch.store.list_devices()

    @app.post("/devices", status_code=201)
    async def pair_device(body: DeviceName):
        if daemon is None:
            raise HTTPException(status_code=404, detail="Daemon mode is required.")
        url = getattr(orch.settings, "advertised_url", None)
        if not remote or url is None:
            return _http_error(409, "pairing_unavailable", "Configure listen_host=0.0.0.0 and advertised_url before pairing a device.")
        device, token = device_auth.create(orch.store, body.name)
        response = JSONResponse(status_code=201, content={"device": device, "pairing": {
            "type": "lgt-device", "version": 1, "url": url,
            "device_id": device["device_id"], "name": device["name"], "token": token,
        }})
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.patch("/devices/{device_id}")
    async def rename_device(device_id: str, body: DeviceName):
        if daemon is None:
            raise HTTPException(status_code=404, detail="Daemon mode is required.")
        name = body.name.strip()
        if not name or not name.isprintable():
            raise ValueError("Device name must contain printable characters.")
        return orch.store.rename_device(device_id, name)

    @app.post("/devices/{device_id}/revoke")
    async def revoke_device(device_id: str):
        if daemon is None:
            raise HTTPException(status_code=404, detail="Daemon mode is required.")
        return device_auth.revoke(orch.store, device_id)

    @app.post("/shutdown")
    async def shutdown():
        if daemon is None:
            raise HTTPException(status_code=404, detail="Daemon mode is required.")
        daemon.request_shutdown()
        return {"status": "stopping"}

    @app.get("/harnesses")
    async def list_harnesses():
        return _plain(orch.harness_registry.list())

    @app.post("/harnesses/scan")
    async def scan_harnesses():
        return _plain(await orch.harness_registry.scan())

    @app.post("/harnesses/custom/probe")
    async def probe_custom_harness(body: CustomProbeBody):
        return _plain(await orch.harness_registry.probe_custom(body.command, body.extra_args))

    @app.get("/harnesses/{harness}/limits")
    async def harness_limits(harness: str):
        if harness not in {item["harness"] for item in orch.harness_registry.list()}:
            raise KeyError(harness)
        return _plain(orch.store.get_harness_limits(harness))

    @app.get("/templates")
    async def list_templates():
        return template_catalog(orch.harness_registry.list())

    @app.post("/bootstrap", status_code=201)
    async def bootstrap(body: BootstrapBody):
        result = await orch.bootstrap(body.agent_templates, body.cwd, body.primary_agent_template)
        _refresh_bus_channels(orch)
        return _plain(result)

    @app.get("/commands")
    async def list_commands():
        return COMMANDS

    @app.get("/me")
    async def get_profile():
        return _plain(orch.store.get_human_profile(orch.human_id))

    @app.patch("/me")
    async def patch_profile(body: ProfilePatch):
        return _plain(await orch.update_profile(body.display_name))

    @app.get("/workspace/settings")
    async def get_workspace_settings():
        return _plain(orch.workspace_settings())

    @app.patch("/workspace/settings")
    async def patch_workspace_settings(body: WorkspaceSettingsPatch):
        choice = body.checkpoint_summarizer
        return _plain(await orch.update_checkpoint_summarizer(choice.harness, choice.model))

    @app.get("/everything")
    async def get_everything():
        return _plain(orch.everything.state())

    @app.post("/everything", status_code=201)
    async def setup_everything(body: EverythingSetup):
        result = await orch.everything.setup(body.agent_id, body.channel_ids, body.alias)
        _refresh_bus_channels(orch)
        return _plain(result)

    @app.patch("/everything")
    async def patch_everything(body: EverythingPatch):
        changes = body.model_dump(include=body.model_fields_set)
        return _plain(await orch.everything.update(**changes))

    @app.patch("/everything/schedules/{schedule_id}")
    async def patch_everything_schedule(schedule_id: str, body: EverythingSchedulePatch):
        return _plain(orch.everything.change_schedule(schedule_id, paused=body.paused))

    @app.delete("/everything/schedules/{schedule_id}")
    async def delete_everything_schedule(schedule_id: str):
        return _plain(orch.everything.delete_schedule(schedule_id))

    @app.put("/everything/channels/{channel_id}")
    async def connect_everything(channel_id: str):
        _require_channel(orch, channel_id)
        return _plain(orch.everything.connect(channel_id))

    @app.delete("/everything/channels/{channel_id}")
    async def disconnect_everything(channel_id: str):
        return _plain(orch.everything.disconnect(channel_id))

    @app.post("/everything/channels/{channel_id}/summary", status_code=202)
    async def summarize_for_everything(channel_id: str):
        orch.everything.request_summary(channel_id)
        return _plain(orch.everything.state())

    @app.post("/everything/messages/{seq}/proposals/{proposal_id}/approve", status_code=201)
    async def approve_proposal(seq: int, proposal_id: str, body: EverythingApproval):
        event = await orch.everything.approve(seq, proposal_id, **body.model_dump())
        _refresh_bus_channels(orch)
        return _plain(event)

    @app.post("/everything/messages/{seq}/proposals/{proposal_id}/decline", status_code=201)
    async def decline_proposal(seq: int, proposal_id: str):
        return _plain(await orch.everything.decline(seq, proposal_id))

    @app.post("/everything/messages/{seq}/requests/{request_id}/approve", status_code=201)
    async def approve_request(seq: int, request_id: str):
        return _plain(await orch.everything.approve_request(seq, request_id))

    @app.post("/everything/messages/{seq}/requests/{request_id}/decline", status_code=201)
    async def decline_request(seq: int, request_id: str):
        return _plain(await orch.everything.decline_request(seq, request_id))

    @app.get("/connections")
    async def get_connections(refresh: bool = False):
        return await orch.connections.refresh() if refresh else orch.connections.state()

    @app.put("/connections/key")
    async def set_connection_key(body: ConnectionKey):
        return await orch.connections.set_key(body.key)

    @app.delete("/connections/key")
    async def remove_connection_key():
        return await orch.connections.remove_key()

    @app.api_route(MCP_PATH, methods=["GET", "POST", "DELETE"], include_in_schema=False)
    async def agent_connections(request: Request):
        body = bytearray()
        async for chunk in request.stream():
            body += chunk
            if len(body) > MAX_REQUEST_BYTES:
                return _http_error(413, "too_large", "This request is too large.")
        token = request.headers.get("authorization", "").removeprefix("Bearer ")
        if (tools := orch.connections.chat_behind(token)) is not None:
            # Everything's own run. Lgt answers it, so nothing else of Composio is in reach.
            if request.method != "POST":
                return Response(status_code=405, headers={"Allow": "POST"})
            answer = await tools.answer(bytes(body))
            return Response(status_code=202) if answer is None else JSONResponse(answer)
        try:
            status, headers, stream = await orch.connections.forward(request.method, request.headers, bytes(body))
        except ComposioError as error:
            return _http_error(502, "composio_unavailable", str(error))
        return StreamingResponse(stream, status_code=status, headers=headers)

    @app.post("/connections/{service_id}/connect", status_code=201)
    async def connect_service(service_id: str):
        return await orch.connections.connect(service_id)

    @app.patch("/connections/{service_id}")
    async def patch_service(service_id: str, body: ConnectionPatch):
        return await orch.connections.set_access(service_id, body.access)

    @app.delete("/connections/{service_id}")
    async def disconnect_service(service_id: str):
        return await orch.connections.disconnect(service_id)

    @app.get("/finished-work")
    async def get_finished_work():
        return _plain(orch.finished_work())

    @app.patch("/finished-work")
    async def patch_finished_work(body: FinishedWorkPatch):
        return _plain(orch.set_finished_work_enabled(body.enabled))

    @app.post("/finished-work/{run_id}/review")
    async def review_finished_work(run_id: str):
        run = orch.store.get_run(run_id)
        _require_channel(orch, run.channel_id)
        return _plain(await orch.mark_finished_work_reviewed(run_id))

    @app.get("/agents")
    async def list_agents():
        return [_plain(agent) for agent in orch.store.list_agents()]

    @app.get("/agents/status")
    async def agent_statuses():
        return _plain(orch.agent_statuses())

    @app.get("/agents/{agent_id}")
    async def get_agent(agent_id: str):
        return _plain(orch.store.get_agent(agent_id))

    @app.post("/agents", status_code=201)
    async def create_agent(body: AgentCreate):
        data = body.model_dump()
        data["agent_id"] = data["agent_id"] or new_id()
        data["avatar"] = data["avatar"] or {}
        agent = Agent(**data)
        try:
            orch.store.get_agent(agent.agent_id)
        except KeyError:
            pass
        else:
            return _http_error(409, "conflict", "An agent with this id already exists.")
        if hasattr(orch, "harness_registry") and hasattr(orch.harness_registry, "prepare_agent"):
            await orch.harness_registry.prepare_agent(agent)
        orch.put_agent(agent)
        return _plain(orch.store.get_agent(agent.agent_id))

    @app.put("/agents/{agent_id}")
    async def replace_agent(agent_id: str, body: AgentReplace):
        current = orch.store.get_agent(agent_id)
        data = body.model_dump()
        if data["avatar"] is None:
            data["avatar"] = current.avatar
        if ("reasoning_effort" not in body.model_fields_set and current.model == data["model"]
                and current.harness == data["harness"]):
            data["reasoning_effort"] = current.reasoning_effort
        agent = Agent(agent_id=agent_id, hue=current.hue, created_at=current.created_at,
                      dm_channel_id=current.dm_channel_id, retired_at=current.retired_at, **data)
        if hasattr(orch, "harness_registry") and hasattr(orch.harness_registry, "prepare_agent"):
            await orch.harness_registry.prepare_agent(agent)
        orch.put_agent(agent)
        return _plain(orch.store.get_agent(agent_id))

    @app.get("/agents/{agent_id}/models")
    async def agent_models(agent_id: str):
        agent = orch.store.get_agent(agent_id)
        await orch.harness_registry.prepare_agent(agent)
        return orch.harness_registry.models_for(agent)

    @app.patch("/agents/{agent_id}/inference")
    async def patch_agent_inference(agent_id: str, body: AgentInference):
        current = orch.store.get_agent(agent_id)
        await orch.harness_registry.prepare_agent(current)
        current = orch.store.get_agent(agent_id)
        model = body.model if "model" in body.model_fields_set else current.model
        effort = current.reasoning_effort
        if "reasoning_effort" in body.model_fields_set:
            effort = body.reasoning_effort
        elif model != current.model:
            entry = next((item for item in orch.harness_registry.models_for(current)
                          if item["id"] == model), None)
            effort = entry["default_reasoning_effort"] if entry else None
        agent = replace(current, model=model, reasoning_effort=effort, updated_at=utc_now())
        orch.put_agent(agent)
        return _plain(orch.store.get_agent(agent_id))

    @app.post("/agents/{agent_id}/retire")
    @app.delete("/agents/{agent_id}")
    async def retire_agent(agent_id: str):
        return _plain(await orch.retire_agent(agent_id))

    @app.get("/channels")
    async def list_channels():
        return _plain(orch.store.list_channel_summaries(orch.human_id))

    @app.post("/channels", status_code=201)
    async def create_channel(body: ChannelCreate):
        channel = orch.create_channel(
            body.name,
            body.kind,
            body.agent_ids,
            body.cwd,
            primary_agent_id=body.primary_agent_id,
        )
        _refresh_bus_channels(orch)
        return _plain(channel)

    @app.patch("/channels/{channel_id}")
    async def patch_channel(channel_id: str, body: ChannelPatch):
        _require_channel(orch, channel_id)
        return _plain(await orch.patch_channel(channel_id, name=body.name, allow_handoff=body.allow_handoff,
                                               primary_agent_id=body.primary_agent_id, focus_mode=body.focus_mode,
                                               checkpoint_mode=body.checkpoint_mode))

    @app.post("/channels/{channel_id}/unarchive")
    async def unarchive_channel(channel_id: str):
        _require_channel(orch, channel_id)
        return _plain(await orch.unarchive_channel(channel_id))

    @app.post("/channels/{channel_id}/read")
    async def mark_read(channel_id: str, body: ReadBody):
        _require_channel(orch, channel_id)
        return _plain(await orch.mark_read(channel_id, body.seq))

    @app.get("/channels/{channel_id}/context")
    async def context_stats(channel_id: str, agent_id: str | None = None):
        _require_channel(orch, channel_id)
        return _plain(orch.context_stats(channel_id, agent_id))

    @app.get("/channels/{channel_id}/members")
    async def list_members(channel_id: str):
        _require_channel(orch, channel_id)
        return orch.store.members(channel_id)

    @app.post("/channels/{channel_id}/members", status_code=201)
    async def add_member(channel_id: str, body: MemberCreate):
        _require_channel(orch, channel_id)
        orch.add_member(channel_id, body.agent_id)
        _refresh_bus_channels(orch)
        return orch.store.members(channel_id)

    @app.delete("/channels/{channel_id}/members/{agent_id}")
    async def remove_member(channel_id: str, agent_id: str):
        _require_channel(orch, channel_id)
        await orch.remove_member(channel_id, agent_id)
        return orch.store.members(channel_id)

    @app.put("/channels/{channel_id}/cwd")
    async def set_channel_cwd(channel_id: str, body: ChannelCwdBody):
        _require_channel(orch, channel_id)
        return _plain(await orch.set_channel_cwd(channel_id, body.cwd))

    @app.get("/channels/{channel_id}/queue")
    async def list_queue(channel_id: str):
        _require_channel(orch, channel_id)
        return orch.queue_items(channel_id)

    @app.get("/channels/{channel_id}/artefacts")
    async def list_artefacts(channel_id: str):
        return await anyio.to_thread.run_sync(artefacts.listing, orch.store.get_channel(channel_id))

    @app.get("/channels/{channel_id}/artefacts/content")
    async def artefact_content(channel_id: str, path: str):
        metadata, data = await anyio.to_thread.run_sync(artefacts.read, orch.store.get_channel(channel_id), path)
        # HTML is never executable at this authenticated origin.
        media = "application/pdf" if metadata["kind"] == "pdf" else "text/plain"
        return Response(data, media_type=media, headers={"Cache-Control": "no-store",
                        "X-Artefact-Revision": metadata["revision"], "Access-Control-Expose-Headers": "X-Artefact-Revision",
                        "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'"})

    @app.post("/channels/{channel_id}/artefacts/attach", status_code=201)
    async def attach_artefact(channel_id: str, body: ArtefactAttach):
        _require_channel(orch, channel_id)
        attachment, source = await orch.attach_artefact(channel_id, body.path, body.revision)
        return {**_attachment_payload(attachment), "source": source}

    @app.patch("/channels/{channel_id}/artefacts", status_code=204)
    async def rename_artefact(channel_id: str, path: str, body: ArtefactRename):
        await orch.mutate_artefact(channel_id, path, body.name)
        return Response(status_code=204)

    @app.delete("/channels/{channel_id}/artefacts", status_code=204)
    async def delete_artefact(channel_id: str, path: str):
        await orch.mutate_artefact(channel_id, path, None)
        return Response(status_code=204)

    @app.post("/channels/{channel_id}/artefacts/preview")
    async def create_artefact_preview(channel_id: str, path: str):
        channel = orch.store.get_channel(channel_id)
        metadata, _ = await anyio.to_thread.run_sync(artefacts.read, channel, path)
        if metadata["kind"] != "html":
            raise WorkspaceError("HTML previews require an HTML artefact")
        now = time.monotonic()
        for key, value in list(previews.items()):
            if value[0] <= now:
                del previews[key]
        if len(previews) >= 128:
            raise WorkspaceError("Too many pending previews; try again shortly")
        ticket = secrets.token_urlsafe(32)
        previews[ticket] = (now + 60, channel_id, channel.cwd, path, metadata["revision"])
        return {"url": f"/artefact-preview/{ticket}", "revision": metadata["revision"]}

    @app.get("/artefact-preview/{ticket}")
    async def artefact_preview(ticket: str):
        entry = previews.pop(ticket, None)
        if entry is None or entry[0] <= time.monotonic():
            raise HTTPException(404, "Preview expired; reopen the artefact")
        _, channel_id, cwd, path, revision = entry
        channel = orch.store.get_channel(channel_id)
        if channel.cwd != cwd:
            raise HTTPException(404, "Working directory changed")
        _, data = await anyio.to_thread.run_sync(lambda: artefacts.read(channel, path, revision=revision))
        return Response(data, media_type="text/html", headers={
            "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "sandbox allow-scripts; default-src 'none'; "
                "script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; "
                "img-src https: data: blob:; font-src https: data:; media-src https: data: blob:; "
                "connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
            "Permissions-Policy": "camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=()",
        })

    @app.post("/channels/{channel_id}/attachments", status_code=201)
    async def upload_attachment(
        channel_id: str,
        request: Request,
        filename: str = Query(min_length=1, max_length=255),
    ):
        """Upload one file as the raw request body; Content-Type is its media type."""
        _require_channel(orch, channel_id)
        declared = request.headers.get("content-length", "")
        limit = orch.settings.attachment_max_bytes
        if declared.isdigit() and int(declared) > limit:
            return _http_error(413, "too_large", f"attachment exceeds the {limit}-byte limit")
        attachment = await orch.create_attachment(
            channel_id, filename, request.headers.get("content-type"), request.stream(),
        )
        return _attachment_payload(attachment)

    @app.get("/attachments/{attachment_id}")
    async def download_attachment(attachment_id: str):
        attachment = orch.store.get_attachment(attachment_id)
        _require_channel(orch, attachment.channel_id)
        # Uploaded HTML or SVG must never run in the workspace origin.
        inline = attachment.media_type in VIEWABLE_IMAGE_TYPES
        return FileResponse(
            attachment.path,
            media_type=attachment.media_type if inline else "application/octet-stream",
            filename=attachment.filename,
            content_disposition_type="inline" if inline else "attachment",
            headers={"X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox"},
        )

    @app.get("/attachments/{attachment_id}/meta")
    async def attachment_metadata(attachment_id: str):
        attachment = orch.store.get_attachment(attachment_id)
        _require_channel(orch, attachment.channel_id)
        return _attachment_payload(attachment)

    @app.get("/attachments/{attachment_id}/thumbnail")
    async def thumbnail(attachment_id: str):
        attachment = orch.store.get_attachment(attachment_id)
        _require_channel(orch, attachment.channel_id)
        if attachment.media_type not in VIEWABLE_IMAGE_TYPES:
            return _http_error(415, "unsupported_media_type", "Thumbnails require an image attachment.")
        from PIL import Image, UnidentifiedImageError

        def render() -> bytes:
            with Image.open(attachment.path) as source:
                if source.width * source.height > 40_000_000:
                    raise AttachmentTooLarge("image dimensions exceed the thumbnail limit")
                source.thumbnail((orch.settings.thumbnail_max_dimension,) * 2)
                output = BytesIO()
                source.convert("RGB").save(output, format="JPEG", quality=82)
                return output.getvalue()

        try:
            data = await anyio.to_thread.run_sync(render)
        except Image.DecompressionBombError:
            return _http_error(413, "too_large", "image dimensions exceed the thumbnail limit")
        except (UnidentifiedImageError, OSError):
            return _http_error(415, "invalid_image", "The attachment is not a readable image.")
        return Response(data, media_type="image/jpeg", headers={"X-Content-Type-Options": "nosniff"})

    @app.delete("/attachments/{attachment_id}", status_code=204)
    async def delete_attachment(attachment_id: str):
        attachment = orch.store.get_attachment(attachment_id)
        _require_channel(orch, attachment.channel_id)
        orch.delete_attachment(attachment_id)

    @app.get("/channels/{channel_id}/events")
    async def list_events(
        channel_id: str,
        before_seq: int | None = Query(default=None, ge=0),
        after_seq: int | None = Query(default=None, ge=0),
        limit: int = Query(default=100, gt=0),
    ):
        _require_channel(orch, channel_id)
        events = orch.store.scrollback(
            channel_id,
            before_seq=before_seq,
            after_seq=after_seq,
            limit=limit,
        )
        return [_event_payload(event, orch.store) for event in events]

    @app.get("/channels/{channel_id}/runs")
    async def list_runs(channel_id: str):
        _require_channel(orch, channel_id)
        return [_plain(run) for run in orch.store.list_runs(channel_id)]

    @app.get("/runs")
    async def list_all_runs(
        agent_id: str | None = None,
        channel_id: str | None = None,
        status: Literal["active", "terminal"] | None = None,
        limit: int = Query(default=100, ge=1, le=500),
    ):
        if channel_id is not None:
            _require_channel(orch, channel_id)
        visible = _channel_ids_for_human(orch)
        queried_channels = [channel_id] if channel_id is not None else sorted(visible)
        runs = [run for cid in queried_channels for run in orch.store.list_runs(
            cid, agent_id=agent_id, status=status, limit=limit, newest_first=True,
        )]
        runs.sort(key=lambda run: (run.started_at or "", run.run_id), reverse=True)
        return [_plain(run) for run in runs[:limit]]

    @app.get("/runs/{run_id}")
    async def get_run(run_id: str):
        run = orch.store.get_run(run_id)
        _require_channel(orch, run.channel_id)
        return _plain(run)

    @app.get("/runs/{run_id}/log")
    async def run_log(run_id: str, tail: int = Query(default=200, ge=1, le=10000)):
        run = orch.store.get_run(run_id)
        _require_channel(orch, run.channel_id)
        # A run id must never contribute path components to the log filename.
        if not run_id.isascii() or not all(char.isalnum() or char in "-_" for char in run_id):
            raise KeyError(run_id)
        path = Path(orch.settings.log_dir) / f"{run_id}.stderr.log"
        if not path.is_file():
            return {"run_id": run_id, "lines": [], "truncated": False}

        def read_tail() -> tuple[list[str], bool]:
            from collections import deque

            with path.open("r", encoding="utf-8", errors="replace") as stream:
                lines = deque(stream, maxlen=tail + 1)
            return [line.rstrip("\r\n") for line in list(lines)[-tail:]], len(lines) > tail

        lines, truncated = await anyio.to_thread.run_sync(read_tail)
        return {"run_id": run_id, "lines": lines, "truncated": truncated}

    @app.get("/usage")
    async def usage(group_by: Literal["agent", "channel", "day"] = "agent", since: str | None = None):
        return _plain(orch.store.usage(group_by=group_by, since=since))

    @app.get("/search")
    async def search(q: str = Query(min_length=1), channel_id: str | None = None,
                     kinds: str | None = None):
        if channel_id is not None:
            _require_channel(orch, channel_id)
        found = orch.store.search(q, channel_id=channel_id,
                                  kinds=kinds.split(",") if kinds else None)
        visible = _channel_ids_for_human(orch)
        return {**found,
                "channels": [item for item in found["channels"] if item["channel_id"] in visible],
                "messages": [item for item in found["messages"] if item["channel_id"] in visible]}

    @app.post("/runs/{run_id}/cancel")
    async def cancel_run(run_id: str):
        run = orch.store.get_run(run_id)
        _require_channel(orch, run.channel_id)
        await orch.cancel_run(run_id)
        return {"status": "cancel_requested", "run_id": run_id}

    @app.get("/channels/{channel_id}/skills")
    async def channel_skills(channel_id: str):
        _require_channel(orch, channel_id)
        return await orch.channel_skills(channel_id)

    @app.post("/channels/{channel_id}/skills/invoke", status_code=201)
    async def invoke_skill(channel_id: str, body: SkillInvocationBody):
        _require_channel(orch, channel_id)
        event = await orch.invoke_skill(channel_id, **body.model_dump())
        return _event_payload(event, orch.store)

    @app.get("/saved-messages")
    async def list_saved_messages():
        return JSONResponse(orch.store.saved_messages(orch.human_id), headers={"Cache-Control": "no-store"})

    @app.put("/channels/{channel_id}/messages/{seq}/saved", status_code=204)
    async def save_message(channel_id: str, seq: int):
        _require_channel(orch, channel_id)
        await orch.set_message_saved(channel_id, seq, True)
        return Response(status_code=204)

    @app.delete("/channels/{channel_id}/messages/{seq}/saved", status_code=204)
    async def unsave_message(channel_id: str, seq: int):
        _require_channel(orch, channel_id)
        await orch.set_message_saved(channel_id, seq, False)
        return Response(status_code=204)

    @app.post("/channels/{channel_id}/messages", status_code=201)
    async def send_message(channel_id: str, body: SendMessageBody):
        _require_channel(orch, channel_id)
        event = await orch.send_message(channel_id, body.text, body.mentions, body.attachments,
                                       body.reply_to_seq, body.reply_selection, send_once_to=body.send_once_to,
                                       answers_seq=body.answers_seq)
        return _event_payload(event, orch.store)

    @app.post("/channels/{channel_id}/reply-preview")
    async def preview_reply(channel_id: str, body: ReplyPreviewBody):
        _require_channel(orch, channel_id)
        return orch.preview_reply(channel_id, body.reply_to_seq, body.reply_selection)

    @app.post("/channels/{channel_id}/messages/{seq}/cancel")
    async def cancel_delivery(channel_id: str, seq: int, body: CancelDeliveryBody | None = None):
        _require_channel(orch, channel_id)
        event = await orch.cancel_delivery(channel_id, seq, body.agent_ids if body else None)
        return _event_payload(event, orch.store)

    @app.post("/channels/{channel_id}/messages/{seq}/steer")
    async def steer_delivery(channel_id: str, seq: int, body: SteerDeliveryBody | None = None):
        _require_channel(orch, channel_id)
        event = await orch.steer_delivery(channel_id, seq, body.agent_id if body else None)
        return _event_payload(event, orch.store)

    @app.patch("/channels/{channel_id}/messages/{seq}")
    async def edit_message(channel_id: str, seq: int, body: EditMessageBody):
        _require_channel(orch, channel_id)
        event = await orch.edit_message(channel_id, seq, body.text, body.deleted)
        return _event_payload(event, orch.store)

    @app.post("/channels/{channel_id}/new")
    async def new_context(channel_id: str):
        _require_channel(orch, channel_id)
        event = await orch.new_context(channel_id)
        return _event_payload(event, orch.store)

    @app.post("/channels/{channel_id}/archive")
    async def archive_channel(channel_id: str):
        _require_channel(orch, channel_id)
        if hasattr(orch, "patch_channel"):
            channel = await orch.patch_channel(channel_id, archived=True)
        else:
            orch.store.archive_channel(channel_id)
            channel = orch.store.get_channel(channel_id)
        _refresh_bus_channels(orch)
        return _plain(channel)

    @app.websocket("/ws")
    async def websocket_endpoint(websocket: WebSocket):
        if not _scope_has_approved_origin(
            websocket.scope, getattr(orch.settings, "allowed_origins", ()), remote=remote,
        ):
            await websocket.close(code=1008, reason="approved origin required")
            return
        await websocket.accept()
        subscription = None
        command_tasks: set[asyncio.Task[None]] = set()
        receive_task: asyncio.Task[Any] | None = None
        event_task: asyncio.Task[Any] | None = None
        error_task: asyncio.Task[Any] | None = None
        revoke_task: asyncio.Task[Any] | None = None
        device_id: str | None = None
        revoked: asyncio.Event | None = None

        async def send_frame(frame: Any) -> None:
            if revoked is not None and revoked.is_set():
                await websocket.close(code=1008, reason="Device credential revoked.")
                raise WebSocketDisconnect(code=1008)
            if isinstance(frame, Mapping) and frame.get("type") == "saved_messages":
                frame = {"type": "saved_messages", "items": orch.store.saved_messages(orch.human_id)}
            await websocket.send_json(frame)

        try:
            try:
                initial = await asyncio.wait_for(websocket.receive_json(), timeout=5) if daemon is not None else await websocket.receive_json()
                if daemon is not None:
                    supplied_token = initial.get("token") if isinstance(initial, dict) else None
                    admin, device_id = authenticate(websocket.scope, supplied_token)
                    if not admin and device_id is None:
                        await websocket.close(code=1008, reason="A valid workspace token is required.")
                        return
                    if device_id is not None:
                        revoked = device_auth.subscribe(device_id)
                        revoke_task = asyncio.create_task(revoked.wait())
                    initial = dict(initial)
                    initial.pop("token")
                if (
                    not isinstance(initial, dict)
                    or set(initial) != {"last_id"}
                    or (initial["last_id"] is not None and (
                        type(initial["last_id"]) is not int or initial["last_id"] < 0
                    ))
                ):
                    await send_frame({
                        "type": "error",
                        "error": {"code": "invalid_cursor", "message": "First frame must contain last_id: a nonnegative integer or null to start from now."},
                    })
                    await websocket.close(code=1008)
                    return
            except TimeoutError:
                await websocket.close(code=1008, reason="Workspace authentication timed out.")
                return
            except (ValueError, WebSocketDisconnect):
                await send_frame({
                    "type": "error",
                    "error": {"code": "invalid_cursor", "message": "First frame must contain last_id: a nonnegative integer or null to start from now."},
                })
                await websocket.close(code=1008)
                return

            last_id = initial["last_id"]
            channel_ids = _channel_ids_for_human(orch)
            replay_cap = orch.settings.replay_cap
            subscription = orch.bus.subscribe(channel_ids, capacity=replay_cap)
            # Subscribe and capture the head without yielding so no live event
            # can fall between establishing the cursor and the subscription.
            head = orch.store.event_head()
            from_now = last_id is None
            if from_now:
                last_id = head
            replay = [] if from_now else orch.store.replay(last_id, sorted(channel_ids), replay_cap + 1)
            snapshots = orch.partial_snapshots(channel_ids)
            queues = orch.queue_snapshots(channel_ids)
            state_frames = orch.snapshot_frames(channel_ids) if hasattr(orch, "snapshot_frames") else []
            replay_max = max([last_id, *(event.id for event in replay)])
            if from_now:
                await send_frame({"type": "cursor", "last_id": head})
            if len(replay) > replay_cap:
                replay_max = head
                await send_frame({"type": "resync", "channels": sorted(channel_ids), "last_id": head})
            else:
                for event in replay:
                    await send_frame({"type": "event", "event": _event_payload(event, orch.store)})

            seen_snapshots: set[Any] = set()
            for snapshot in snapshots:
                snapshot_id = _snapshot_identifier(snapshot)
                if snapshot_id is not None:
                    try:
                        if snapshot_id in seen_snapshots:
                            continue
                        seen_snapshots.add(snapshot_id)
                    except TypeError:
                        pass
                await send_frame(_plain(snapshot))
            for queue in queues:
                await send_frame(queue)
            for frame in state_frames:
                await send_frame(_plain(frame))

            command_errors: asyncio.Queue[dict[str, Any]] = asyncio.Queue()

            async def run_command(raw: Any) -> None:
                try:
                    await _dispatch_ws_command(orch, raw)
                except BaseException as error:
                    if isinstance(error, asyncio.CancelledError):
                        raise
                    await command_errors.put({"type": "error", **_command_error(error)})

            def command_done(task: asyncio.Task[None]) -> None:
                command_tasks.discard(task)

            receive_task = asyncio.create_task(websocket.receive())
            event_task = asyncio.create_task(subscription.queue.get())
            error_task = asyncio.create_task(command_errors.get())
            while True:
                waiting = {receive_task, event_task, error_task}
                if revoke_task is not None:
                    waiting.add(revoke_task)
                done, _ = await asyncio.wait(
                    waiting,
                    return_when=asyncio.FIRST_COMPLETED,
                )
                if revoke_task in done:
                    await websocket.close(code=1008, reason="Device credential revoked.")
                    return
                if receive_task in done:
                    try:
                        incoming = receive_task.result()
                    except WebSocketDisconnect:
                        return
                    if incoming.get("type") == "websocket.disconnect":
                        return
                    if incoming.get("type") != "websocket.receive":
                        await send_frame({
                            "type": "error",
                            "error": {"code": "invalid_command", "message": "Expected a JSON command object."},
                        })
                    else:
                        raw_text = incoming.get("text")
                        try:
                            raw = json.loads(raw_text) if isinstance(raw_text, str) else incoming.get("bytes")
                            if isinstance(raw, bytes):
                                raw = json.loads(raw.decode("utf-8"))
                        except (json.JSONDecodeError, UnicodeDecodeError, TypeError):
                            raw = None
                        if raw is None:
                            await send_frame({
                                "type": "error",
                                "error": {"code": "invalid_command", "message": "Command frame must contain valid JSON."},
                            })
                        else:
                            task = asyncio.create_task(run_command(raw))
                            command_tasks.add(task)
                            task.add_done_callback(command_done)
                    receive_task = asyncio.create_task(websocket.receive())

                if error_task in done:
                    await send_frame(error_task.result())
                    error_task = asyncio.create_task(command_errors.get())

                if event_task in done:
                    message = event_task.result()
                    durable_id = _event_id(message)
                    if durable_id is None or durable_id > replay_max:
                        if durable_id is not None:
                            replay_max = max(replay_max, durable_id)
                        await send_frame(_plain(message))
                    if isinstance(message, Mapping) and message.get("type") == "resync":
                        await websocket.close(code=1013, reason="event queue overflow; resync required")
                        return
                    event_task = asyncio.create_task(subscription.queue.get())
        except WebSocketDisconnect:
            return
        finally:
            # Starlette's WebSocket test client (and server shutdown) cancels
            # the connection task immediately after sending disconnect. Finish
            # local cleanup, and let already accepted workspace commands reach
            # their durable mailbox operation, before honoring that cancellation.
            with anyio.CancelScope(shield=True):
                if subscription is not None:
                    orch.bus.unsubscribe(subscription)
                if device_id is not None and revoked is not None:
                    device_auth.unsubscribe(device_id, revoked)
                transient_tasks = tuple(
                    task for task in (receive_task, event_task, error_task, revoke_task)
                    if task is not None
                )
                for task in transient_tasks:
                    if not task.done():
                        task.cancel()
                if transient_tasks:
                    await asyncio.gather(*transient_tasks, return_exceptions=True)
                accepted_commands = tuple(command_tasks)
                if accepted_commands:
                    await asyncio.gather(*accepted_commands, return_exceptions=True)

    return app


async def _dispatch_ws_command(orch: Any, raw: Any) -> None:
    if not isinstance(raw, dict) or not isinstance(raw.get("type"), str):
        raise ValueError("Command must be an object with a string type.")
    command_model = _WS_COMMAND_MODELS.get(raw["type"])
    if command_model is None:
        raise ValueError("Unknown command type.")
    try:
        command = command_model.model_validate(raw)
    except ValidationError:
        raise ValueError("Command fields are invalid or incomplete.") from None

    if isinstance(command, _WSSendMessage):
        await orch.send_message(command.channel_id, command.text, command.mentions, command.attachments,
                                command.reply_to_seq, command.reply_selection, send_once_to=command.send_once_to,
                                answers_seq=command.answers_seq)
    elif isinstance(command, _WSEditMessage):
        await orch.edit_message(
            command.channel_id,
            command.target_seq,
            command.text,
            command.deleted,
        )
    elif isinstance(command, _WSCancelRun):
        await orch.cancel_run(command.run_id)
    elif isinstance(command, _WSNewContext):
        await orch.new_context(command.channel_id)
    elif isinstance(command, _WSCancelDelivery):
        await orch.cancel_delivery(command.channel_id, command.target_seq, command.agent_ids)
