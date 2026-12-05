"""One harness turn: identity, memory, gateway tools, then the answer."""

from __future__ import annotations

from harbor.gateway import Gateway
from harbor.identity import Principal, StudioIdentity, Unauthorized
from harbor.memory import Memory
from harbor.model import compose, model_public, plan
from harbor.observability import Trace

SESSION_ID_MIN = 33


class SessionIdError(ValueError):
    pass


def invoke(identity: StudioIdentity, memory: Memory, gateway: Gateway, token: str, session_id: str, prompt: str) -> dict:
    if len(session_id) < SESSION_ID_MIN:
        raise SessionIdError("runtimeSessionId must be at least 33 characters")
    prompt = prompt.strip()
    if not prompt:
        raise SessionIdError("A prompt is required")

    trace = Trace()
    with trace.span("identity.authorize", "identity") as span:
        principal = identity.authorize(token)
        span.attributes = {"actorId": principal.actor_id, "role": principal.role, "clientId": principal.client_id}

    with trace.span("memory.retrieve", "memory") as span:
        turns = memory.last_turns(principal.actor_id, session_id)
        records = memory.retrieve(principal.actor_id, prompt)
        span.attributes = {"actorId": principal.actor_id, "records": len(records), "turns": len(turns)}

    with trace.span("harness.plan", "harness") as span:
        calls = plan(prompt, records, turns)
        span.attributes = {"modelId": model_public()["modelId"], "tools": [call["name"] for call in calls]}

    results = []
    for call in calls:
        with trace.span("gateway.tools/call", "gateway") as span:
            result = gateway.call(call["name"], call["arguments"], principal)
            span.status = "OK" if result.ok else "ERROR"
            span.attributes = {
                "tool": result.name,
                "ok": result.ok,
                "outbound": gateway.outbound()["credentialProviderType"],
            }
            results.append(result)

    with trace.span("harness.respond", "harness") as span:
        answer = compose(prompt, principal.name, records, turns, results)
        span.attributes = {"modelId": model_public()["modelId"], "runtime": "studio"}

    with trace.span("memory.create_event", "memory") as span:
        memory.add_event(principal.actor_id, session_id, "user", prompt)
        memory.add_event(principal.actor_id, session_id, "assistant", answer)
        extracted = memory.extract(principal.actor_id, prompt)
        span.attributes = {"events": 2, "extracted": len(extracted)}

    with trace.span("observability.export", "observability") as span:
        span.attributes = {
            "destination": "studio",
            "spans": len(trace.spans) + 1,
            "aws": "CloudWatch Transaction Search receives these spans from a deployed harness.",
        }

    return {
        "answer": answer,
        "sessionId": session_id,
        "principal": principal.public(),
        "model": model_public(),
        "memory": {
            "retrieved": [record.public() for record in records],
            "extracted": [record.public() for record in extracted],
        },
        "tools": [result.public() for result in results],
        "trace": trace.public(),
    }


def require_principal(identity: StudioIdentity, token: str) -> Principal:
    return identity.authorize(token)
