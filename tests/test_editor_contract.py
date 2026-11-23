"""Circuits produced by the schematic editor (frontend/src/contract.test.ts) must be
accepted by the backend schema, pass ERC, and simulate to the analytic answer."""
import json
import math
from pathlib import Path
import pytest
from backend import spice
from backend.netlist import Circuit, erc

FIXTURE = json.loads((Path(__file__).parent / "fixtures" / "editor_circuits.json").read_text())


@pytest.mark.parametrize("name", sorted(FIXTURE))
def test_schema_and_erc(name):
    c = Circuit.model_validate(FIXTURE[name])
    assert [i for i in erc(c) if i.severity == "error"] == []


@pytest.mark.skipif(not spice.ngspice_available(), reason="ngspice not installed")
def test_simulates_to_analytic():
    div = spice.simulate_circuit(Circuit.model_validate(FIXTURE["divider"]))
    # ngspice ASCII wrdata output carries 9 significant digits
    assert div["values"]["v(out)"] == pytest.approx(12 * 4.7 / 14.7, rel=1e-7)
    rc = spice.simulate_circuit(Circuit.model_validate(FIXTURE["rc"]))["traces"]
    worst = max(abs(v - 5 * (1 - math.exp(-t / 1e-3))) for t, v in zip(rc["time"], rc["v(out)"]))
    assert worst < 5e-3
