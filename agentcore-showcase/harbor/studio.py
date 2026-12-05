"""Wires the studio stand-ins into one Harbor desk."""

from __future__ import annotations

import secrets
import threading
import uuid

from harbor.agent import invoke
from harbor.blueprint import public_view
from harbor.gateway import Gateway
from harbor.identity import OPERATORS, StudioIdentity
from harbor.memory import Memory
from harbor.ops import HarborOps


class Studio:
    def __init__(self, issuer: str):
        self.issuer = issuer
        self.lock = threading.Lock()
        self.ops = HarborOps()
        self.gateway = Gateway(self.ops)
        self.memory = Memory()
        self.identity = StudioIdentity(secrets.token_bytes(32), issuer)
        self._seed()

    def _seed(self) -> None:
        self.memory.seed("mara-chen", "SEMANTIC", "The operator's vessel is MV Solstice at Berth 4.")
        self.memory.seed("mara-chen", "USER_PREFERENCE", "Reports draft in meters.")
        self.memory.seed("jonas-hale", "SEMANTIC", "The operator's vessel is MV Keel at Berth 7.")
        self.memory.seed("jonas-hale", "USER_PREFERENCE", "Show tide windows after 22:00.")

    def operators(self) -> list[dict]:
        return [
            {
                "id": operator_id,
                "actorId": operator["actor_id"],
                "name": operator["name"],
                "role": operator["role"],
                "watch": operator["watch"],
            }
            for operator_id, operator in OPERATORS.items()
        ]

    def open_session(self, operator_id: str) -> dict:
        token = self.identity.issue(operator_id)
        principal = self.identity.authorize(token)
        return {
            "token": token,
            "sessionId": str(uuid.uuid4()),
            "principal": principal.public(),
        }

    def turn(self, token: str, session_id: str, prompt: str) -> dict:
        with self.lock:
            return invoke(self.identity, self.memory, self.gateway, token, session_id, prompt)

    def memory_for(self, token: str) -> dict:
        principal = self.identity.authorize(token)
        records = self.memory.retrieve(principal.actor_id, "")
        return {"principal": principal.public(), "records": [record.public() for record in records]}

    def blueprint(self) -> dict:
        view = public_view(f"{self.issuer}/.well-known/openid-configuration")
        view["tools"] = list(self.gateway.tools.values())
        view["runtime"] = "studio"
        return view
