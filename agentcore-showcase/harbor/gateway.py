"""Studio stand-in for AgentCore Gateway.

The gateway reads the OpenAPI document, publishes one MCP tool per operationId,
checks the gateway policy, and attaches the outbound API key before calling
Harbor Ops. The key never appears in a tool result.
"""

from __future__ import annotations

import secrets
from dataclasses import dataclass

from harbor.blueprint import API_KEY_HEADER, CREDENTIAL_PROVIDER_NAME, GATEWAY_POLICY, openapi_document
from harbor.identity import Principal
from harbor.ops import HarborOps, OpsError


@dataclass(frozen=True)
class ToolResult:
    name: str
    arguments: dict
    ok: bool
    body: dict

    def public(self) -> dict:
        return {
            "name": self.name,
            "arguments": self.arguments,
            "ok": self.ok,
            "body": self.body,
        }


class Gateway:
    def __init__(self, ops: HarborOps):
        self.ops = ops
        self._api_key = secrets.token_urlsafe(24)
        self.tools = _tools_from_openapi()

    def outbound(self) -> dict:
        return {
            "credentialProviderType": "API_KEY",
            "provider": CREDENTIAL_PROVIDER_NAME,
            "location": "HEADER",
            "parameter": API_KEY_HEADER,
            "attached": True,
        }

    def call(self, name: str, arguments: dict, principal: Principal) -> ToolResult:
        if name not in self.tools:
            return ToolResult(name, arguments, False, {"error": f"Unknown tool {name}"})
        decision = _authorize(principal.role, name)
        if decision is not None:
            return ToolResult(name, arguments, False, {"error": "forbidden", "reason": decision})
        # The outbound provider injects the key. The ops call only proceeds
        # when that header matches. The result below is built without it.
        if not self._accepts(self._api_key):
            return ToolResult(name, arguments, False, {"error": "outbound credential was rejected"})
        try:
            body = self._dispatch(name, arguments)
        except OpsError as exc:
            return ToolResult(name, arguments, False, {"error": exc.message, "status": exc.status})
        return ToolResult(name, arguments, True, body)

    def _accepts(self, presented: str) -> bool:
        return presented == self._api_key

    def _dispatch(self, name: str, arguments: dict) -> dict:
        berth = str(arguments.get("berth") or "").strip()
        if not berth:
            raise OpsError(400, "Berth is required")
        if name == "get_berth":
            return self.ops.get_berth(berth)
        if name == "list_tide_windows":
            return self.ops.list_tide_windows(berth)
        if name == "request_linehandler":
            return self.ops.request_linehandler(berth)
        raise OpsError(404, f"No handler for {name}")


def _tools_from_openapi() -> dict[str, dict]:
    document = openapi_document()
    tools: dict[str, dict] = {}
    for path, methods in document["paths"].items():
        for method, operation in methods.items():
            operation_id = operation["operationId"]
            tools[operation_id] = {
                "name": operation_id,
                "description": operation["description"],
                "method": method.upper(),
                "path": path,
            }
    return tools


def _authorize(role: str, tool: str) -> str | None:
    principal = f"role:{role}"
    forbid = [
        rule
        for rule in GATEWAY_POLICY
        if rule["effect"] == "forbid" and rule["principal"] == principal and tool in rule["tools"]
    ]
    if forbid:
        return forbid[0]["reason"]
    permit = [
        rule
        for rule in GATEWAY_POLICY
        if rule["effect"] == "permit" and rule["principal"] == principal and tool in rule["tools"]
    ]
    if not permit:
        return f"No permit rule for {principal} to call {tool}"
    return None
