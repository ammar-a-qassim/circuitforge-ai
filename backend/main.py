from fastapi import FastAPI
from pydantic import BaseModel, Field

app = FastAPI(title="CircuitForge POC", version="0.1.0")

class Divider(BaseModel):
    vin: float = Field(ge=-1000, le=1000)
    r1: float = Field(gt=0, le=1e12)
    r2: float = Field(gt=0, le=1e12)


def calculate_divider(vin: float, r1: float, r2: float) -> float:
    return vin * r2 / (r1 + r2)


@app.get("/health")
def health():
    return {"status": "ok", "scope": "proof-of-concept"}


@app.post("/tools/voltage-divider")
def divider(req: Divider):
    return {"vout": calculate_divider(req.vin, req.r1, req.r2), "unit": "V", "method": "analytical"}
