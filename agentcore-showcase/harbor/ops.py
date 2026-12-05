"""Harbor Ops, the REST API the gateway exposes as MCP tools."""

from __future__ import annotations

import itertools
from dataclasses import dataclass, field


BERTHS = {
    "2": {"berth": "2", "vessel": None, "draft_limit_m": 14.0, "status": "vacant", "cargo": None},
    "4": {
        "berth": "4",
        "vessel": "MV Solstice",
        "draft_limit_m": 12.4,
        "status": "alongside",
        "cargo": "containers",
    },
    "7": {
        "berth": "7",
        "vessel": "MV Keel",
        "draft_limit_m": 9.1,
        "status": "approaching",
        "cargo": "bulk grain",
    },
}

TIDE_WINDOWS = {
    "4": [
        {"start": "06:40", "end": "08:10", "max_draft_m": 11.8},
        {"start": "18:20", "end": "19:50", "max_draft_m": 12.1},
    ],
    "7": [
        {"start": "21:10", "end": "22:40", "max_draft_m": 8.6},
        {"start": "23:05", "end": "00:30", "max_draft_m": 9.0},
    ],
}


class OpsError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


@dataclass
class WorkOrder:
    work_order_id: str
    berth: str
    vessel: str | None
    status: str

    def public(self) -> dict:
        return {
            "workOrderId": self.work_order_id,
            "berth": self.berth,
            "vessel": self.vessel,
            "status": self.status,
        }


@dataclass
class HarborOps:
    orders: list[WorkOrder] = field(default_factory=list)
    _ids: itertools.count = field(default_factory=lambda: itertools.count(1001))

    def get_berth(self, berth: str) -> dict:
        record = BERTHS.get(str(berth))
        if record is None:
            raise OpsError(404, f"No berth {berth}")
        return dict(record)

    def list_tide_windows(self, berth: str) -> dict:
        self.get_berth(berth)
        return {"berth": str(berth), "vessel": BERTHS[str(berth)]["vessel"], "windows": list(TIDE_WINDOWS.get(str(berth), []))}

    def request_linehandler(self, berth: str) -> dict:
        record = self.get_berth(berth)
        order = WorkOrder(f"LH-{next(self._ids)}", str(berth), record["vessel"], "queued")
        self.orders.append(order)
        return order.public()
