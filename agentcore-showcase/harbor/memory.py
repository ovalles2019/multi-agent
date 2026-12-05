"""Studio stand-in for AgentCore Memory.

Short-term memory is the event list for one actor and session. Long-term
memory is the records a semantic strategy and a user-preference strategy
would extract. Namespaces match the blueprint templates.
"""

from __future__ import annotations

import itertools
import re
from dataclasses import dataclass, field


def facts_namespace(actor_id: str) -> str:
    return f"/operators/{actor_id}/facts"


def preferences_namespace(actor_id: str) -> str:
    return f"/operators/{actor_id}/preferences"


@dataclass
class Record:
    record_id: str
    actor_id: str
    namespace: str
    strategy: str
    text: str

    def public(self) -> dict:
        return {
            "recordId": self.record_id,
            "namespace": self.namespace,
            "strategy": self.strategy,
            "text": self.text,
        }


@dataclass
class Event:
    event_id: str
    actor_id: str
    session_id: str
    role: str
    text: str


@dataclass
class Memory:
    records: list[Record] = field(default_factory=list)
    events: list[Event] = field(default_factory=list)
    _ids: itertools.count = field(default_factory=lambda: itertools.count(1))

    def seed(self, actor_id: str, strategy: str, text: str) -> Record:
        namespace = preferences_namespace(actor_id) if strategy == "USER_PREFERENCE" else facts_namespace(actor_id)
        record = Record(f"mem-{next(self._ids):04d}", actor_id, namespace, strategy, text)
        self.records.append(record)
        return record

    def last_turns(self, actor_id: str, session_id: str, k: int = 6) -> list[Event]:
        owned = [event for event in self.events if event.actor_id == actor_id and event.session_id == session_id]
        return owned[-k:]

    def retrieve(self, actor_id: str, query: str) -> list[Record]:
        owned = [record for record in self.records if record.actor_id == actor_id]
        preferences = [record for record in owned if record.namespace.endswith("/preferences")]
        facts = [record for record in owned if record.namespace.endswith("/facts")]
        ranked = sorted(facts, key=lambda record: _score(query, record.text), reverse=True)
        return preferences + ranked

    def add_event(self, actor_id: str, session_id: str, role: str, text: str) -> Event:
        event = Event(f"evt-{next(self._ids):04d}", actor_id, session_id, role, text)
        self.events.append(event)
        return event

    def extract(self, actor_id: str, user_text: str) -> list[Record]:
        """Pull preference and fact records the strategies would write."""
        found: list[Record] = []
        lowered = user_text.lower()
        if re.search(r"\bfeet\b|\bfoot\b", lowered):
            found.append(self.seed(actor_id, "USER_PREFERENCE", "Reports draft in feet."))
        elif re.search(r"\bmeters?\b|\bmetric\b", lowered):
            found.append(self.seed(actor_id, "USER_PREFERENCE", "Reports draft in meters."))
        if re.search(r"after 22|after 10\s*pm|night window", lowered):
            found.append(self.seed(actor_id, "USER_PREFERENCE", "Show tide windows after 22:00."))
        named = re.search(r"\bmy vessel is\s+(mv\s+[a-z]+)\b", lowered)
        if named:
            vessel = " ".join(part.capitalize() if part != "mv" else "MV" for part in named.group(1).split())
            found.append(self.seed(actor_id, "SEMANTIC", f"The operator's vessel is {vessel}."))
        remember = re.search(r"\bremember that\s+(.+)", user_text, flags=re.IGNORECASE)
        if remember and not found:
            found.append(self.seed(actor_id, "USER_PREFERENCE", remember.group(1).strip().rstrip(".")))
        return found


def _score(query: str, text: str) -> int:
    words = {word for word in re.findall(r"[a-z0-9]+", query.lower()) if len(word) > 2}
    haystack = set(re.findall(r"[a-z0-9]+", text.lower()))
    return len(words & haystack)
