"""Studio stand-in for AgentCore Identity inbound JWT authorization.

AWS validates a Cognito, Okta, Entra ID, or other OIDC token from the
discovery URL on the harness and the gateway. This module checks the same
claims (audience, client, expiry) with an HMAC token so the studio can run
without an identity provider.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from dataclasses import dataclass

from harbor.blueprint import ALLOWED_AUDIENCE, ALLOWED_CLIENT

OPERATORS = {
    "mara": {
        "actor_id": "mara-chen",
        "name": "Mara Chen",
        "role": "planner",
        "watch": "Day planner",
    },
    "jonas": {
        "actor_id": "jonas-hale",
        "name": "Jonas Hale",
        "role": "planner",
        "watch": "Night planner",
    },
    "asha": {
        "actor_id": "asha-reid",
        "name": "Asha Reid",
        "role": "auditor",
        "watch": "Read-only audit",
    },
}


class Unauthorized(Exception):
    pass


@dataclass(frozen=True)
class Principal:
    actor_id: str
    name: str
    role: str
    client_id: str
    operator_id: str

    def public(self) -> dict:
        return {
            "actorId": self.actor_id,
            "name": self.name,
            "role": self.role,
            "clientId": self.client_id,
            "audience": ALLOWED_AUDIENCE,
        }


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64url_decode(text: str) -> bytes:
    padding = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(text + padding)


class StudioIdentity:
    def __init__(self, secret: bytes, issuer: str, now=time.time):
        self._secret = secret
        self.issuer = issuer
        self._now = now

    def issue(self, operator_id: str, ttl_seconds: int = 8 * 60 * 60) -> str:
        operator = OPERATORS.get(operator_id)
        if operator is None:
            raise Unauthorized(f"Unknown operator {operator_id}")
        now = int(self._now())
        payload = {
            "iss": self.issuer,
            "sub": operator["actor_id"],
            "aud": ALLOWED_AUDIENCE,
            "client_id": ALLOWED_CLIENT,
            "name": operator["name"],
            "role": operator["role"],
            "operator": operator_id,
            "iat": now,
            "exp": now + ttl_seconds,
        }
        header = _b64url(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode())
        body = _b64url(json.dumps(payload, separators=(",", ":")).encode())
        signing = f"{header}.{body}".encode()
        signature = _b64url(hmac.new(self._secret, signing, hashlib.sha256).digest())
        return f"{header}.{body}.{signature}"

    def authorize(self, token: str) -> Principal:
        parts = token.split(".")
        if len(parts) != 3:
            raise Unauthorized("Token is not a JWT")
        header, body, signature = parts
        expected = _b64url(hmac.new(self._secret, f"{header}.{body}".encode(), hashlib.sha256).digest())
        if not hmac.compare_digest(expected, signature):
            raise Unauthorized("Token signature was rejected")
        try:
            claims = json.loads(_b64url_decode(body))
        except (json.JSONDecodeError, ValueError) as exc:
            raise Unauthorized("Token payload is not JSON") from exc
        if claims.get("aud") != ALLOWED_AUDIENCE:
            raise Unauthorized("Token audience was rejected")
        if claims.get("client_id") not in {ALLOWED_CLIENT}:
            raise Unauthorized("Token client was rejected")
        if int(claims.get("exp", 0)) <= int(self._now()):
            raise Unauthorized("Token is expired")
        operator_id = claims.get("operator")
        operator = OPERATORS.get(operator_id)
        if operator is None or operator["actor_id"] != claims.get("sub"):
            raise Unauthorized("Token subject does not match an operator")
        if claims.get("role") != operator["role"]:
            raise Unauthorized("Token role does not match the operator")
        return Principal(
            actor_id=operator["actor_id"],
            name=operator["name"],
            role=operator["role"],
            client_id=ALLOWED_CLIENT,
            operator_id=operator_id,
        )

    def discovery(self) -> dict:
        return {
            "issuer": self.issuer,
            "jwks_uri": f"{self.issuer}/jwks",
            "authorization_endpoint": f"{self.issuer}/authorize",
            "token_endpoint": f"{self.issuer}/token",
            "id_token_signing_alg_values_supported": ["HS256"],
            "note": (
                "Studio IdP. A deployed harness uses a real OIDC discovery URL "
                "such as a Cognito user pool."
            ),
        }
