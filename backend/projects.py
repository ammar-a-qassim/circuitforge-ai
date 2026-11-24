"""Projects with immutable, content-hashed versions (SQLite prototype).

docs/02: "Immutable project versions" + "Foreign keys to ... netlist version hash".
- A version is never updated or deleted (enforced by SQLite triggers).
- Each version records its parent; saving requires parent == latest version
  (optimistic concurrency), otherwise the caller gets a conflict.
- content_sha256 hashes the canonical schematic JSON; netlist_sha256 hashes the
  SPICE netlist generated from the attached circuit (null if it did not validate).
PostgreSQL replaces this in the cloud phase; the schema maps 1:1.
"""
from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from pydantic import ValidationError

from backend.netlist import Circuit, to_spice

DEFAULT_DB = Path(__file__).resolve().parents[1] / "data" / "circuitforge.db"
MAX_SCHEMATIC_BYTES = 2_000_000

SCHEMA = """
CREATE TABLE IF NOT EXISTS projects (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_versions (
    project_id     TEXT    NOT NULL REFERENCES projects(id),
    number         INTEGER NOT NULL,
    parent         INTEGER,
    message        TEXT    NOT NULL,
    created_at     TEXT    NOT NULL,
    content_sha256 TEXT    NOT NULL,
    netlist_sha256 TEXT,
    schematic      TEXT    NOT NULL,
    circuit        TEXT,
    PRIMARY KEY (project_id, number)
);
CREATE TRIGGER IF NOT EXISTS project_versions_no_update
    BEFORE UPDATE ON project_versions
    BEGIN SELECT RAISE(ABORT, 'project versions are immutable'); END;
CREATE TRIGGER IF NOT EXISTS project_versions_no_delete
    BEFORE DELETE ON project_versions
    BEGIN SELECT RAISE(ABORT, 'project versions are immutable'); END;
"""


class NotFound(LookupError):
    pass


class Conflict(RuntimeError):
    def __init__(self, latest: int | None):
        super().__init__(f"project has moved on: latest version is {latest}")
        self.latest = latest


class InvalidSchematic(ValueError):
    pass


def canonical(obj) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def sha256(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def check_schematic(s: dict) -> str:
    """Light structural check; the editor owns the full schematic format. Returns canonical JSON."""
    if s.get("format") != "circuitforge.schematic" or s.get("version") != 1:
        raise InvalidSchematic("expected format 'circuitforge.schematic' version 1")
    if not isinstance(s.get("parts"), list) or not isinstance(s.get("wires"), list):
        raise InvalidSchematic("schematic needs 'parts' and 'wires' arrays")
    try:
        text = canonical(s)
    except ValueError as e:
        raise InvalidSchematic(f"schematic is not plain JSON: {e}") from e
    if len(text.encode()) > MAX_SCHEMATIC_BYTES:
        raise InvalidSchematic(f"schematic larger than {MAX_SCHEMATIC_BYTES} bytes")
    return text


class ProjectStore:
    def __init__(self, path: str | Path | None = None):
        self.path = Path(path or os.environ.get("CF_DB") or DEFAULT_DB)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self._db() as db:
            db.executescript(SCHEMA)

    @contextmanager
    def _db(self):
        db = sqlite3.connect(self.path, timeout=10, isolation_level=None)  # explicit transactions
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys = ON")
        try:
            yield db
        finally:
            db.close()

    # ---- projects
    def create_project(self, name: str) -> dict:
        p = {"id": uuid.uuid4().hex, "name": name, "created_at": _now()}
        with self._db() as db:
            db.execute("INSERT INTO projects VALUES (:id, :name, :created_at)", p)
        return {**p, "latest_version": None}

    def list_projects(self) -> list[dict]:
        with self._db() as db:
            rows = db.execute("""
                SELECT p.*, (SELECT MAX(number) FROM project_versions v WHERE v.project_id = p.id) AS latest_version
                FROM projects p ORDER BY p.created_at DESC""").fetchall()
        return [dict(r) for r in rows]

    def get_project(self, pid: str) -> dict:
        for p in self.list_projects():
            if p["id"] == pid:
                return p
        raise NotFound(f"project {pid} not found")

    # ---- versions
    def save_version(self, pid: str, *, parent: int | None, message: str, schematic: dict,
                     circuit: dict | None) -> dict:
        """Create version latest+1. Returns the new version summary, or the latest one
        with unchanged=True when the schematic is identical to it."""
        text = check_schematic(schematic)
        content_hash = sha256(text)
        circuit_text = netlist_hash = None
        circuit_error = None
        if circuit is not None:
            try:
                c = Circuit.model_validate(circuit)
                circuit_text = c.model_dump_json()
                netlist_hash = sha256(to_spice(c))
            except ValidationError as e:
                circuit_error = f"circuit not stored: {e.error_count()} schema error(s)"
        with self._db() as db:
            db.execute("BEGIN IMMEDIATE")  # serialize writers: latest check + insert are atomic
            try:
                if db.execute("SELECT 1 FROM projects WHERE id = ?", (pid,)).fetchone() is None:
                    raise NotFound(f"project {pid} not found")
                latest = db.execute("SELECT * FROM project_versions WHERE project_id = ? "
                                    "ORDER BY number DESC LIMIT 1", (pid,)).fetchone()
                latest_n = latest["number"] if latest else None
                if parent != latest_n:
                    raise Conflict(latest_n)
                if latest and latest["content_sha256"] == content_hash:
                    db.execute("ROLLBACK")
                    return {**self._summary(latest), "unchanged": True}
                row = {"project_id": pid, "number": (latest_n or 0) + 1, "parent": latest_n,
                       "message": message, "created_at": _now(), "content_sha256": content_hash,
                       "netlist_sha256": netlist_hash, "schematic": text, "circuit": circuit_text}
                db.execute("INSERT INTO project_versions VALUES (:project_id, :number, :parent, :message, "
                           ":created_at, :content_sha256, :netlist_sha256, :schematic, :circuit)", row)
                db.execute("COMMIT")
            except BaseException:
                if db.in_transaction:
                    db.execute("ROLLBACK")
                raise
        out = {**self._summary(row), "unchanged": False}
        if circuit_error:
            out["warning"] = circuit_error
        return out

    def list_versions(self, pid: str) -> list[dict]:
        self.get_project(pid)
        with self._db() as db:
            rows = db.execute("SELECT * FROM project_versions WHERE project_id = ? ORDER BY number DESC",
                              (pid,)).fetchall()
        return [self._summary(r) for r in rows]

    def get_version(self, pid: str, number: int) -> dict:
        with self._db() as db:
            r = db.execute("SELECT * FROM project_versions WHERE project_id = ? AND number = ?",
                           (pid, number)).fetchone()
        if r is None:
            raise NotFound(f"version {number} of project {pid} not found")
        return {**self._summary(r), "schematic": json.loads(r["schematic"]),
                "circuit": json.loads(r["circuit"]) if r["circuit"] else None}

    @staticmethod
    def _summary(r) -> dict:
        return {k: r[k] for k in ("project_id", "number", "parent", "message", "created_at",
                                  "content_sha256", "netlist_sha256")}
