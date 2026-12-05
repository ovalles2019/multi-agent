"""Planner and answer writer for the studio harness loop.

The deployed harness runs this loop inside Strands against the pinned Bedrock
model. The studio makes the same tool decision from the operator's words and
memory so the four services can be demonstrated without model credentials.
"""

from __future__ import annotations

import re

from harbor.blueprint import MODEL_ID
from harbor.gateway import ToolResult
from harbor.memory import Event, Record

_VESSEL_BERTH = {"solstice": "4", "keel": "7"}
_METERS_TO_FEET = 3.280839895


def plan(prompt: str, records: list[Record], turns: list[Event]) -> list[dict]:
    text = prompt.lower().strip()
    if _asks_about_prior_order(text):
        return []
    if _is_memory_write(text):
        return []
    berth = resolve_berth(text, records)
    calls: list[dict] = []
    if _mentions(text, ["linehandler", "line handler", "mooring"]):
        calls.append({"name": "request_linehandler", "arguments": {"berth": berth or ""}})
    if berth and _mentions(text, ["tide", "window", "sail"]):
        calls.append({"name": "list_tide_windows", "arguments": {"berth": berth}})
    if berth and _mentions(text, ["draft", "berth", "vessel", "where", "alongside", "status"]):
        calls.append({"name": "get_berth", "arguments": {"berth": berth}})
    if not calls and berth and not _mentions(text, ["remember", "prefer", "from now on", "i want"]):
        calls.append({"name": "get_berth", "arguments": {"berth": berth}})
    # One call per tool. A question can still read a berth and a tide together.
    seen: set[str] = set()
    unique = []
    for call in calls:
        if call["name"] in seen:
            continue
        seen.add(call["name"])
        unique.append(call)
    return unique


def compose(
    prompt: str,
    name: str,
    records: list[Record],
    turns: list[Event],
    results: list[ToolResult],
) -> str:
    prior = _order_from_turns(turns)
    if _asks_about_prior_order(prompt.lower()) and not results:
        if prior:
            return f"The work order from this session is {prior}. It is queued with the mooring gang."
        return "This session has no work order yet."

    unit = draft_unit(records)
    night = wants_night_windows(records)
    sentences: list[str] = []
    for result in results:
        sentences.append(_render_result(result, unit, night))
    if sentences:
        return " ".join(sentences)

    if re.search(r"\bfeet\b|\bfoot\b", prompt.lower()):
        return f"I'll remember that, {name.split()[0]}. The next draft I read will be in feet."
    if re.search(r"\bmeters?\b|\bmetric\b", prompt.lower()):
        return f"I'll remember that, {name.split()[0]}. The next draft I read will be in meters."
    if re.search(r"\bremember\b|\bprefer\b", prompt.lower()):
        return f"I'll keep that for {name}."
    return (
        f"I don't have a vessel on file for {name}. "
        "Name a berth and I can read it through the gateway."
    )


def resolve_berth(text: str, records: list[Record]) -> str | None:
    numbered = re.search(r"\bberth\s+([0-9]+)\b", text)
    if numbered:
        return numbered.group(1)
    for vessel, berth in _VESSEL_BERTH.items():
        if vessel in text:
            return berth
    # Memory.retrieve ranks facts by query score, so an older vessel fact and
    # a newer one can tie and the older one wins the first match. A newer
    # vessel fact supersedes the older one, so scan facts newest-first and
    # resolve the most recent applicable fact before any mutating tool call.
    for record in reversed(records):
        if not record.namespace.endswith("/facts"):
            continue
        for vessel, berth in _VESSEL_BERTH.items():
            if vessel in record.text.lower():
                return berth
    return None


def draft_unit(records: list[Record]) -> str:
    unit = "meters"
    for record in records:
        if not record.namespace.endswith("/preferences"):
            continue
        if "feet" in record.text.lower():
            unit = "feet"
        elif "meter" in record.text.lower():
            unit = "meters"
    return unit


def wants_night_windows(records: list[Record]) -> bool:
    return any("after 22:00" in record.text for record in records if record.namespace.endswith("/preferences"))


def model_public() -> dict:
    return {
        "modelId": MODEL_ID,
        "runtime": "studio",
        "note": "The studio plans the tool call locally. Deploy the harness to run the same blueprint on the managed Strands loop.",
    }


def _render_result(result: ToolResult, unit: str, night: bool) -> str:
    body = result.body
    if not result.ok:
        if body.get("error") == "forbidden":
            return (
                f"The gateway refused {result.name}. {body.get('reason', 'The policy did not allow it.')}"
            )
        return f"The gateway could not complete {result.name}. {body.get('error', 'The tool failed.')}"
    if result.name == "get_berth":
        return _berth_sentence(body, unit)
    if result.name == "list_tide_windows":
        return _tide_sentence(body, night)
    if result.name == "request_linehandler":
        vessel = body.get("vessel") or "an empty berth"
        return (
            f"Work order {body['workOrderId']} is queued for Berth {body['berth']} ({vessel})."
        )
    return f"{result.name} completed."


def _berth_sentence(body: dict, unit: str) -> str:
    berth = body["berth"]
    vessel = body.get("vessel")
    limit = body["draft_limit_m"]
    draft = _format_draft(limit, unit)
    if not vessel:
        return f"Berth {berth} is vacant. The draft limit is {draft}."
    return (
        f"{vessel} is {body['status']} at Berth {berth}, carrying {body['cargo']}. "
        f"The draft limit is {draft}."
    )


def _format_draft(meters: float, unit: str) -> str:
    if unit == "feet":
        feet = round(meters * _METERS_TO_FEET, 1)
        return f"{feet} ft (the berth record is {meters} m)"
    return f"{meters} m"


def _tide_sentence(body: dict, night: bool) -> str:
    vessel = body.get("vessel") or f"Berth {body['berth']}"
    windows = body.get("windows") or []
    if not windows:
        return f"{vessel} has no tide window on file."
    rendered = ", ".join(f"{window['start']}–{window['end']}" for window in windows)
    if not night:
        return f"{vessel} can take {rendered}."
    later = [window for window in windows if window["start"] >= "22:00"]
    if not later:
        return f"{vessel} can take {rendered}. None of those start after 22:00."
    chosen = ", ".join(f"{window['start']}–{window['end']}" for window in later)
    return (
        f"{vessel} can take {rendered}. "
        f"Your preference is windows after 22:00, so take {chosen}."
    )


def _asks_about_prior_order(text: str) -> bool:
    return "work order" in text or "just open" in text or "did you open" in text


def _order_from_turns(turns: list[Event]) -> str | None:
    for event in reversed(turns):
        if event.role != "assistant":
            continue
        match = re.search(r"\bLH-\d+\b", event.text)
        if match:
            return match.group(0)
    return None


def _mentions(text: str, words: list[str]) -> bool:
    return any(word in text for word in words)


def _is_memory_write(text: str) -> bool:
    return (
        text.startswith("remember")
        or text.startswith("i prefer")
        or "from now on" in text
        or "i want drafts" in text
    )
