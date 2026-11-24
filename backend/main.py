from typing import Any

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from backend import breadboard, spice
from backend.jobs import JobQueue, QueueFull
from backend.netlist import Circuit, erc, to_spice
from backend.projects import Conflict, InvalidSchematic, NotFound, ProjectStore

app = FastAPI(title="CircuitForge POC", version="0.4.0")
queue = JobQueue(workers=2, max_pending=50)
_store: ProjectStore | None = None


def store() -> ProjectStore:
    """Opened lazily (DB path: $CF_DB or starter/data/circuitforge.db); tests swap it out."""
    global _store
    if _store is None:
        _store = ProjectStore()
    return _store


class Divider(BaseModel):
    vin: float = Field(ge=-1000, le=1000)
    r1: float = Field(gt=0, le=1e12)
    r2: float = Field(gt=0, le=1e12)


def calculate_divider(vin: float, r1: float, r2: float) -> float:
    return vin * r2 / (r1 + r2)


@app.get("/health")
def health():
    return {"status": "ok", "scope": "proof-of-concept", "ngspice": spice.ngspice_available()}


@app.post("/tools/voltage-divider")
def divider(req: Divider):
    return {"vout": calculate_divider(req.vin, req.r1, req.r2), "unit": "V", "method": "analytical"}


@app.post("/circuits/validate")
def validate_circuit(circuit: Circuit):
    """Schema validation happens on parse (422); this adds ERC and shows the generated netlist."""
    issues = erc(circuit)
    ok = not any(i.severity == "error" for i in issues)
    return {"valid": ok, "issues": [i.model_dump() for i in issues],
            "spice_netlist": to_spice(circuit) if ok else None}


@app.post("/simulations", status_code=202)
def create_simulation(circuit: Circuit):
    issues = erc(circuit)
    if any(i.severity == "error" for i in issues):
        raise HTTPException(400, {"message": "ERC failed", "issues": [i.model_dump() for i in issues]})
    if not spice.ngspice_available():
        raise HTTPException(503, "ngspice not installed on this server")
    try:
        job = queue.submit(lambda: spice.simulate_circuit(circuit))
    except QueueFull as e:
        raise HTTPException(429, str(e))
    return {"id": job.id, "status": job.status,
            "warnings": [i.model_dump() for i in issues]}


def _job_or_404(job_id: str):
    job = queue.get(job_id)
    if job is None:
        raise HTTPException(404, "simulation not found")
    return job


@app.get("/simulations/{job_id}")
def get_simulation(job_id: str):
    return _job_or_404(job_id).summary()


@app.get("/simulations/{job_id}/traces")
def get_traces(job_id: str):
    job = _job_or_404(job_id)
    if job.status != "succeeded":
        raise HTTPException(409, f"simulation is {job.status}")
    if job.result["analysis"] != "tran":
        raise HTTPException(409, "op analysis has no traces; see 'values' on the simulation")
    return {"id": job.id, "traces": job.result["traces"]}


# ---------------------------------------------------------------- breadboard

class BreadboardCheck(BaseModel):
    circuit: Circuit
    breadboard: breadboard.Breadboard


@app.get("/breadboard/boards")
def list_boards():
    return breadboard.BOARDS


@app.post("/breadboard/compare")
def compare_breadboard(req: BreadboardCheck):
    """Physical connectivity of the breadboard vs the circuit's nets (match = every part placed, no issues)."""
    return breadboard.compare_circuit(req.circuit, req.breadboard).as_dict()


# ---------------------------------------------------------------- projects

class NewProject(BaseModel):
    name: str = Field(min_length=1, max_length=100, pattern=r"^[^\r\n]*$")


class NewVersion(BaseModel):
    parent: int | None = Field(description="version this edit is based on; null for the first version")
    message: str = Field(default="", max_length=500)
    schematic: dict[str, Any]
    circuit: dict[str, Any] | None = None


def _project_call(fn, *args, **kw):
    try:
        return fn(*args, **kw)
    except NotFound as e:
        raise HTTPException(404, str(e))
    except Conflict as e:
        raise HTTPException(409, {"message": str(e), "latest_version": e.latest})
    except InvalidSchematic as e:
        raise HTTPException(422, str(e))


@app.post("/projects", status_code=201)
def create_project(req: NewProject):
    return store().create_project(req.name)


@app.get("/projects")
def list_projects():
    return store().list_projects()


@app.get("/projects/{pid}")
def get_project(pid: str):
    return _project_call(store().get_project, pid)


@app.post("/projects/{pid}/versions", status_code=201)
def create_version(pid: str, req: NewVersion):
    return _project_call(store().save_version, pid, parent=req.parent, message=req.message,
                         schematic=req.schematic, circuit=req.circuit)


@app.get("/projects/{pid}/versions")
def list_versions(pid: str):
    return _project_call(store().list_versions, pid)


@app.get("/projects/{pid}/versions/{number}")
def get_version(pid: str, number: int):
    return _project_call(store().get_version, pid, number)
