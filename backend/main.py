from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from backend import spice
from backend.jobs import JobQueue, QueueFull
from backend.netlist import Circuit, erc, to_spice

app = FastAPI(title="CircuitForge POC", version="0.2.0")
queue = JobQueue(workers=2, max_pending=50)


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
