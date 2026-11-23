import time
import pytest
from fastapi.testclient import TestClient
from backend import spice
from backend.main import app

client = TestClient(app)
needs_ngspice = pytest.mark.skipif(not spice.ngspice_available(), reason="ngspice not installed")

RC = {"name": "rc", "components": [
    {"type": "vsource", "id": "V1", "nodes": ["in", "0"], "pulse": {"v1": 0, "v2": 5}},
    {"type": "resistor", "id": "R1", "nodes": ["in", "out"], "resistance": 1000},
    {"type": "capacitor", "id": "C1", "nodes": ["out", "0"], "capacitance": 1e-6}],
    "analysis": {"type": "tran", "step": 1e-5, "stop": 5e-3}}


def wait(job_id, timeout=20):
    end = time.time() + timeout
    while time.time() < end:
        body = client.get(f"/simulations/{job_id}").json()
        if body["status"] in ("succeeded", "failed"):
            return body
        time.sleep(0.05)
    raise AssertionError("simulation did not finish")


def test_validate_endpoint():
    body = client.post("/circuits/validate", json=RC).json()
    assert body["valid"] and "R_R1 in out 1000" in body["spice_netlist"]
    bad = {**RC, "components": RC["components"][:2]}  # drop C1 -> 'out' is an open net
    body = client.post("/circuits/validate", json=bad).json()
    assert not body["valid"] and body["issues"][0]["code"] == "open_net"


def test_erc_failure_rejected_before_queue():
    bad = {**RC, "components": RC["components"][:2]}
    r = client.post("/simulations", json=bad)
    assert r.status_code == 400 and r.json()["detail"]["issues"]


@needs_ngspice
def test_tran_job_lifecycle_and_traces():
    r = client.post("/simulations", json=RC)
    assert r.status_code == 202
    job = wait(r.json()["id"])
    assert job["status"] == "succeeded", job
    assert job["metadata"]["engine"] == "ngspice" and job["metadata"]["fidelity"] == "L2"
    traces = client.get(f"/simulations/{job['id']}/traces").json()["traces"]
    assert set(traces) == {"time", "v(in)", "v(out)", "i(V1)"}
    assert len(traces["time"]) == len(traces["v(out)"]) == job["metadata"]["points"]


@needs_ngspice
def test_op_job_values():
    op = {**RC, "analysis": {"type": "op"},
          "components": [{**RC["components"][0], "pulse": None, "dc": 5}, RC["components"][1],
                         {"type": "resistor", "id": "R2", "nodes": ["out", "0"], "resistance": 1000}]}
    job = wait(client.post("/simulations", json=op).json()["id"])
    assert job["values"]["v(out)"] == pytest.approx(2.5)
    assert client.get(f"/simulations/{job['id']}/traces").status_code == 409


def test_unknown_job_404():
    assert client.get("/simulations/doesnotexist").status_code == 404
