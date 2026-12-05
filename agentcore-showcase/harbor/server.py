"""HTTP desk for the Harbor studio."""

from __future__ import annotations

import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from harbor.agent import SessionIdError
from harbor.identity import Unauthorized
from harbor.studio import Studio

STATIC = Path(__file__).resolve().parents[1] / "static"
CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
}


def dispatch(studio: Studio, method: str, target: str, body: bytes) -> tuple[int, bytes, str]:
    parsed = urlparse(target)
    path = parsed.path
    query = parse_qs(parsed.query)

    if path == "/api/health" and method == "GET":
        return _json(200, {"ok": True, "runtime": "studio"})
    if path == "/api/blueprint" and method == "GET":
        return _json(200, studio.blueprint())
    if path == "/api/operators" and method == "GET":
        return _json(200, {"operators": studio.operators()})
    if path == "/studio-idp/.well-known/openid-configuration" and method == "GET":
        return _json(200, studio.identity.discovery())
    if path == "/api/session" and method == "POST":
        payload = _read_json(body)
        try:
            return _json(200, studio.open_session(str(payload.get("operator") or "")))
        except Unauthorized as exc:
            return _json(401, {"error": str(exc)})
    if path == "/api/invoke" and method == "POST":
        payload = _read_json(body)
        try:
            turn = studio.turn(
                str(payload.get("token") or ""),
                str(payload.get("sessionId") or ""),
                str(payload.get("prompt") or ""),
            )
        except Unauthorized as exc:
            return _json(401, {"error": str(exc)})
        except SessionIdError as exc:
            return _json(400, {"error": str(exc)})
        return _json(200, turn)
    if path == "/api/memory" and method == "GET":
        token = (query.get("token") or [""])[0]
        try:
            return _json(200, studio.memory_for(token))
        except Unauthorized as exc:
            return _json(401, {"error": str(exc)})
    if method == "GET" and path == "/favicon.ico":
        return _static("/favicon.svg")
    if method == "GET":
        return _static(path)
    return _json(404, {"error": "Not found"})


def _json(status: int, payload: dict) -> tuple[int, bytes, str]:
    return status, json.dumps(payload).encode("utf-8"), "application/json; charset=utf-8"


def _read_json(body: bytes) -> dict:
    if not body:
        return {}
    try:
        payload = json.loads(body)
    except json.JSONDecodeError:
        return {}
    return payload if isinstance(payload, dict) else {}


def _static(path: str) -> tuple[int, bytes, str]:
    relative = "index.html" if path in {"", "/"} else path.lstrip("/")
    root = STATIC.resolve()
    candidate = (root / relative).resolve()
    if not candidate.is_relative_to(root) or not candidate.is_file():
        return _json(404, {"error": "Not found"})
    return 200, candidate.read_bytes(), CONTENT_TYPES.get(candidate.suffix, "application/octet-stream")


def make_handler(studio: Studio):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            self._respond()

        def do_POST(self):  # noqa: N802
            self._respond()

        def _respond(self):
            length = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(length) if length else b""
            status, payload, content_type = dispatch(studio, self.command, self.path, body)
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, fmt: str, *args):
            return

    return Handler


def serve(host: str, port: int, public_url: str) -> ThreadingHTTPServer:
    studio = Studio(f"{public_url.rstrip('/')}/studio-idp")
    server = ThreadingHTTPServer((host, port), make_handler(studio))
    return server


def main() -> None:
    port = int(os.environ.get("PORT", "8765"))
    host = os.environ.get("HOST", "0.0.0.0")
    public = os.environ.get("HARBOR_PUBLIC_URL", f"http://127.0.0.1:{port}")
    server = serve(host, port, public)
    print(f"Harbor studio at http://127.0.0.1:{port}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
