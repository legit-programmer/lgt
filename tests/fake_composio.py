"""A stand-in for Composio: its session, link and account routes, and a small MCP server behind them."""

from __future__ import annotations

import json
from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response


KEY = "ak_fake_key_for_tests"
API = "https://backend.composio.test"


class FakeComposio:
    def __init__(self, api: str = API) -> None:
        self.api = api
        self.key = KEY
        self.sessions: dict[str, dict[str, Any]] = {}
        self.deleted_sessions: list[str] = []
        self.accounts: dict[str, dict[str, Any]] = {}
        self.calls: list[tuple[str, str]] = []
        self.mcp_requests: list[dict[str, Any]] = []
        self.link_url = "https://connect.composio.test/link/lk_1"
        self.mcp_url: str | None = None
        self.app = FastAPI()
        self._routes()

    def add_account(self, slug: str, user_id: str, status: str = "ACTIVE") -> str:
        account_id = f"ca_{len(self.accounts) + 1}"
        self.accounts[account_id] = {"id": account_id, "user_id": user_id, "toolkit": {"slug": slug}, "status": status}
        return account_id

    def finish_sign_in(self, slug: str) -> None:
        for account in self.accounts.values():
            if account["toolkit"]["slug"] == slug:
                account["status"] = "ACTIVE"

    def _routes(self) -> None:
        app, base = self.app, "/api/v3.1"

        @app.middleware("http")
        async def authenticate(request: Request, call_next):
            self.calls.append((request.method, request.url.path))
            if request.headers.get("x-api-key") != self.key:
                return JSONResponse({"error": {"message": "Invalid API key"}}, 401)
            return await call_next(request)

        @app.post(base + "/tool_router/session", status_code=201)
        async def create(request: Request):
            session_id = f"trs_{len(self.sessions) + 1}"
            self.sessions[session_id] = await request.json()
            return {"session_id": session_id, "mcp": {
                "type": "http", "url": self.mcp_url or f"{self.api}/tool_router/{session_id}/mcp"}}

        @app.delete(base + "/tool_router/session/{session_id}")
        async def delete(session_id: str):
            self.deleted_sessions.append(session_id)
            return {"success": self.sessions.pop(session_id, None) is not None}

        @app.get(base + "/tool_router/session/{session_id}/toolkits")
        async def toolkits(session_id: str):
            if session_id not in self.sessions:
                return JSONResponse({"error": {"message": "no session"}}, 404)
            session = self.sessions[session_id]
            items = []
            for slug in session["toolkits"]["enable"]:
                account = next((a for a in reversed(self.accounts.values())
                                if a["toolkit"]["slug"] == slug and a["user_id"] == session["user_id"]), None)
                items.append({"slug": slug, "name": slug, "connected_account": account})
            return {"items": items, "total_pages": 1, "current_page": 1}

        @app.post(base + "/tool_router/session/{session_id}/link", status_code=201)
        async def link(session_id: str, request: Request):
            if session_id not in self.sessions:
                return JSONResponse({"error": {"message": "no session"}}, 404)
            slug = (await request.json())["toolkit"]
            account = self.add_account(slug, self.sessions[session_id]["user_id"], "INITIATED")
            return {"redirect_url": self.link_url, "connected_account_id": account, "link_token": "lk_1"}

        @app.get(base + "/connected_accounts")
        async def accounts():
            return {"items": list(self.accounts.values())}

        @app.delete(base + "/connected_accounts/{account_id}")
        async def remove(account_id: str):
            return {"success": self.accounts.pop(account_id, None) is not None}

        @app.api_route("/tool_router/{session_id}/mcp", methods=["GET", "POST", "DELETE"])
        async def mcp(session_id: str, request: Request):
            body = await request.body()
            self.mcp_requests.append({"session": session_id, "method": request.method,
                                      "headers": dict(request.headers), "body": body})
            if session_id not in self.sessions:
                return JSONResponse({"error": "gone"}, 404)
            if request.method != "POST":
                return Response(status_code=405, headers={"Allow": "POST"})
            message = json.loads(body)
            if "id" not in message:
                return Response(status_code=202)
            result = self._answer(message)
            text = f"event: message\ndata: {json.dumps({'jsonrpc': '2.0', 'id': message['id'], **result})}\n\n"
            return Response(text, media_type="text/event-stream", headers={"Mcp-Session-Id": "mcp-1"})

    @staticmethod
    def _answer(message: dict[str, Any]) -> dict[str, Any]:
        method = message["method"]
        if method == "initialize":
            return {"result": {"protocolVersion": message["params"]["protocolVersion"],
                               "capabilities": {"tools": {}}, "serverInfo": {"name": "composio", "version": "1"}}}
        if method == "tools/list":
            return {"result": {"tools": [{"name": "COMPOSIO_SEARCH_TOOLS", "description": "Find a tool",
                                          "annotations": {"readOnlyHint": True},
                                          "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}}}}]}}
        if method == "tools/call":
            return {"result": {"content": [{"type": "text", "text": "3 unread mails"}]}}
        return {"error": {"code": -32601, "message": "Method not found"}}
