import json
import sqlite3
import threading
import pytest
from fastapi.testclient import TestClient
from backend import main
from backend.projects import ProjectStore

FIX = json.loads((__import__("pathlib").Path(__file__).parent / "fixtures" / "editor_circuits.json").read_text())
SCHEM = {"format": "circuitforge.schematic", "version": 1, "name": "t", "parts": [], "wires": [],
         "analysis": {"type": "op"}}


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "_store", ProjectStore(tmp_path / "t.db"))
    return TestClient(main.app)


def new_project(client):
    r = client.post("/projects", json={"name": "demo"})
    assert r.status_code == 201
    return r.json()["id"]


def save(client, pid, parent, schematic=SCHEM, circuit=None, message="m"):
    return client.post(f"/projects/{pid}/versions",
                       json={"parent": parent, "message": message, "schematic": schematic, "circuit": circuit})


def test_version_lifecycle(client):
    pid = new_project(client)
    v1 = save(client, pid, None, circuit=FIX["divider"]).json()
    assert v1["number"] == 1 and v1["parent"] is None and len(v1["netlist_sha256"]) == 64
    s2 = {**SCHEM, "name": "changed"}
    v2 = save(client, pid, 1, s2, message="rename").json()
    assert v2["number"] == 2 and v2["parent"] == 1 and v2["netlist_sha256"] is None
    assert v2["content_sha256"] != v1["content_sha256"]
    assert [v["number"] for v in client.get(f"/projects/{pid}/versions").json()] == [2, 1]
    full = client.get(f"/projects/{pid}/versions/1").json()
    assert full["schematic"] == SCHEM and full["circuit"]["components"][0]["id"] == "V1"
    assert client.get("/projects").json()[0]["latest_version"] == 2


def test_unchanged_content_does_not_create_version(client):
    pid = new_project(client)
    save(client, pid, None)
    r = save(client, pid, 1, dict(reversed(list(SCHEM.items()))))  # same content, other key order
    assert r.json()["unchanged"] is True and r.json()["number"] == 1


def test_stale_parent_conflicts(client):
    pid = new_project(client)
    save(client, pid, None)
    save(client, pid, 1, {**SCHEM, "name": "a"})
    r = save(client, pid, 1, {**SCHEM, "name": "b"})  # based on v1, but v2 exists
    assert r.status_code == 409 and r.json()["detail"]["latest_version"] == 2
    assert save(client, pid, None, {**SCHEM, "name": "c"}).status_code == 409


def test_concurrent_saves_one_wins(client, tmp_path):
    pid = new_project(client)
    codes = []
    def go(i): codes.append(save(client, pid, None, {**SCHEM, "name": f"n{i}"}).status_code)
    ts = [threading.Thread(target=go, args=(i,)) for i in range(8)]
    [t.start() for t in ts]; [t.join() for t in ts]
    assert sorted(codes) == [201] + [409] * 7


def test_invalid_circuit_saved_without_netlist(client):
    pid = new_project(client)
    r = save(client, pid, None, circuit={"components": [], "analysis": {"type": "op"}}).json()
    assert r["netlist_sha256"] is None and "warning" in r


@pytest.mark.parametrize("bad", [{"format": "x", "version": 1, "parts": [], "wires": []},
                                 {"format": "circuitforge.schematic", "version": 2, "parts": [], "wires": []},
                                 {"format": "circuitforge.schematic", "version": 1}])
def test_invalid_schematic_rejected(client, bad):
    assert save(client, new_project(client), None, bad).status_code == 422


def test_not_found(client):
    assert client.get("/projects/nope").status_code == 404
    assert save(client, "nope", None).status_code == 404
    pid = new_project(client)
    assert client.get(f"/projects/{pid}/versions/7").status_code == 404


def test_versions_immutable_at_db_level(tmp_path):
    s = ProjectStore(tmp_path / "i.db")
    pid = s.create_project("x")["id"]
    s.save_version(pid, parent=None, message="", schematic=SCHEM, circuit=None)
    db = sqlite3.connect(tmp_path / "i.db")
    for sql in ("UPDATE project_versions SET message = 'x'", "DELETE FROM project_versions"):
        with pytest.raises(sqlite3.IntegrityError, match="immutable"):
            db.execute(sql)
