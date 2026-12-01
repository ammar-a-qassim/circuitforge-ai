"""Production entry point: built editor (frontend/dist) at /, the API at /api.

Run:  uvicorn backend.site:app --host 127.0.0.1 --port 8100
Set CF_BASIC_AUTH="user:password" to require HTTP Basic Auth on every request
(the POC API has no auth of its own, so do this whenever it is reachable from the internet).
"""
import base64
import hmac
import os
from pathlib import Path

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

from backend.main import app as api

DIST = Path(__file__).resolve().parent.parent / "frontend" / "dist"

site = FastAPI(title="CircuitForge site", docs_url=None, redoc_url=None, openapi_url=None)
site.mount("/api", api)
site.mount("/", StaticFiles(directory=DIST, html=True, check_dir=False), name="editor")


class Guard:
    """Basic Auth (optional) + no-cache on HTML so a rebuilt editor shows up on the next reload."""

    def __init__(self, app, credentials: str | None):
        self.app = app
        self.expected = (
            b"Basic " + base64.b64encode(credentials.encode()) if credentials else None
        )

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        if self.expected is not None:
            given = dict(scope["headers"]).get(b"authorization", b"")
            if not hmac.compare_digest(given, self.expected):
                await send({"type": "http.response.start", "status": 401, "headers": [
                    (b"www-authenticate", b'Basic realm="CircuitForge", charset="UTF-8"'),
                    (b"content-type", b"text/plain")]})
                return await send({"type": "http.response.body", "body": b"Authentication required"})

        path = scope["path"]
        html = path.endswith("/") or path.endswith(".html")

        async def send_wrapper(message):
            if html and message["type"] == "http.response.start":
                message.setdefault("headers", [])
                message["headers"] = list(message["headers"]) + [(b"cache-control", b"no-cache")]
            await send(message)

        await self.app(scope, receive, send_wrapper)


app = Guard(site, os.environ.get("CF_BASIC_AUTH") or None)
