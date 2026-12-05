"""In-process traces in the shape AgentCore Observability vend to CloudWatch.

A deployed harness emits these spans without application code once CloudWatch
Transaction Search is enabled. The studio records the same steps so a turn
can be read without an AWS account.
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field


@dataclass
class Span:
    name: str
    service: str
    status: str
    attributes: dict
    duration_ms: float

    def public(self) -> dict:
        return {
            "name": self.name,
            "service": self.service,
            "status": self.status,
            "attributes": self.attributes,
            "durationMs": round(self.duration_ms, 3),
        }


@dataclass
class Trace:
    spans: list[Span] = field(default_factory=list)

    def span(self, name: str, service: str, attributes: dict | None = None, status: str = "OK"):
        return _SpanContext(self, name, service, attributes or {}, status)

    def public(self) -> list[dict]:
        return [span.public() for span in self.spans]


class _SpanContext:
    def __init__(self, trace: Trace, name: str, service: str, attributes: dict, status: str):
        self.trace = trace
        self.name = name
        self.service = service
        self.attributes = attributes
        self.status = status
        self._started = 0.0

    def __enter__(self):
        self._started = time.perf_counter()
        return self

    def __exit__(self, exc_type, exc, tb):
        if exc is not None:
            self.status = "ERROR"
            self.attributes = {**self.attributes, "error": exc.__class__.__name__}
        self.trace.spans.append(
            Span(
                name=self.name,
                service=self.service,
                status=self.status,
                attributes=self.attributes,
                duration_ms=(time.perf_counter() - self._started) * 1000,
            )
        )
        return False
