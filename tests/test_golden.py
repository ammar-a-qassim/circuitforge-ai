"""10 golden circuits: ngspice (via circuit JSON v1) vs closed-form solutions.
Roadmap weeks 3-4 exit gate."""
import math
import pytest
from backend import spice
from backend.netlist import Circuit, erc

# Tolerance rel=1e-7: ngspice ASCII output carries 9 significant digits.
pytestmark = pytest.mark.skipif(not spice.ngspice_available(), reason="ngspice not installed")


def R(id, a, b, r): return {"type": "resistor", "id": id, "nodes": [a, b], "resistance": r}
def C(id, a, b, c): return {"type": "capacitor", "id": id, "nodes": [a, b], "capacitance": c}
def L(id, a, b, l): return {"type": "inductor", "id": id, "nodes": [a, b], "inductance": l}
def V(id, a, b, dc=0.0, pulse=None):
    d = {"type": "vsource", "id": id, "nodes": [a, b], "dc": dc}
    if pulse: d["pulse"] = pulse
    return d
def I(id, a, b, dc): return {"type": "isource", "id": id, "nodes": [a, b], "dc": dc}
OP = {"type": "op"}


def run(components, analysis=OP, probes=None):
    c = Circuit.model_validate({"name": "golden", "components": components,
                                "analysis": analysis, "probes": probes})
    assert [i for i in erc(c) if i.severity == "error"] == []
    return spice.simulate_circuit(c)


def max_err(traces, key, f):
    return max(abs(v - f(t)) for t, v in zip(traces["time"], traces[key]))


# ---- DC operating point --------------------------------------------------

def test_01_divider():
    v = run([V("V1", "in", "0", 5), R("R1", "in", "out", 1e3), R("R2", "out", "0", 1e3)])["values"]
    assert v["v(out)"] == pytest.approx(2.5, rel=1e-7)


def test_02_series_ladder():
    v = run([V("V1", "in", "0", 9), R("R1", "in", "a", 1e3), R("R2", "a", "b", 2e3),
             R("R3", "b", "0", 3e3)])["values"]
    assert v["v(a)"] == pytest.approx(9 * 5 / 6, rel=1e-7)
    assert v["v(b)"] == pytest.approx(9 * 3 / 6, rel=1e-7)


def test_03_parallel_and_source_current():
    v = run([V("V1", "in", "0", 10), R("R1", "in", "out", 1e3),
             R("R2", "out", "0", 2e3), R("R3", "out", "0", 2e3)])["values"]
    assert v["v(out)"] == pytest.approx(5.0, rel=1e-7)
    assert v["i(V1)"] == pytest.approx(-5e-3, rel=1e-7)  # SPICE: delivering source -> negative


def test_04_current_source_ohms_law():
    v = run([I("I1", "0", "out", 1e-3), R("R1", "out", "0", 2.2e3)])["values"]
    assert v["v(out)"] == pytest.approx(2.2, rel=1e-7)


def test_05_wheatstone_bridge():
    v = run([V("V1", "in", "0", 10), R("R1", "in", "a", 1e3), R("R2", "a", "0", 1e3),
             R("R3", "in", "b", 1e3), R("R4", "b", "0", 3e3)])["values"]
    assert v["v(a)"] == pytest.approx(5.0, rel=1e-7)
    assert v["v(b)"] - v["v(a)"] == pytest.approx(2.5, rel=1e-7)


def test_06_superposition():
    v = run([V("V1", "s1", "0", 10), V("V2", "s2", "0", 5), R("R1", "s1", "out", 1e3),
             R("R2", "s2", "out", 1e3), R("R3", "out", "0", 1e3)])["values"]
    assert v["v(out)"] == pytest.approx((10 + 5) / 3, rel=1e-7)


# ---- transient ---------------------------------------------------------

def test_07_rc_charge():
    tau = 1e-3
    t = run([V("V1", "in", "0", pulse={"v1": 0, "v2": 5}), R("R1", "in", "out", 1e3),
             C("C1", "out", "0", 1e-6)], {"type": "tran", "step": 1e-5, "stop": 5e-3},
            [{"kind": "v", "node": "out"}])["traces"]
    assert max_err(t, "v(out)", lambda x: 5 * (1 - math.exp(-x / tau))) < 5e-3


def test_08_rc_discharge():
    tau = 1e-3  # op point uses pulse v1=5 V, so C starts charged
    t = run([V("V1", "in", "0", pulse={"v1": 5, "v2": 0}), R("R1", "in", "out", 1e3),
             C("C1", "out", "0", 1e-6)], {"type": "tran", "step": 1e-5, "stop": 5e-3},
            [{"kind": "v", "node": "out"}])["traces"]
    assert t["v(out)"][0] == pytest.approx(5.0, rel=1e-6)
    assert max_err(t, "v(out)", lambda x: 5 * math.exp(-x / tau)) < 5e-3


def test_09_rl_step_current():
    tau = 10e-3 / 100
    t = run([V("V1", "in", "0", pulse={"v1": 0, "v2": 10}), R("R1", "in", "a", 100),
             L("L1", "a", "0", 10e-3)], {"type": "tran", "step": 1e-6, "stop": 5e-4},
            [{"kind": "i", "component": "L1"}])["traces"]
    assert max_err(t, "i(L1)", lambda x: 0.1 * (1 - math.exp(-x / tau))) < 1e-4


def test_10_rlc_underdamped_step():
    r, l, c = 10.0, 1e-3, 1e-6
    a = r / (2 * l)
    wd = math.sqrt(1 / (l * c) - a * a)
    vc = lambda x: 1 - math.exp(-a * x) * (math.cos(wd * x) + a / wd * math.sin(wd * x))
    t = run([V("V1", "in", "0", pulse={"v1": 0, "v2": 1}), R("R1", "in", "a", r),
             L("L1", "a", "b", l), C("C1", "b", "0", c)],
            {"type": "tran", "step": 1e-7, "stop": 1e-3}, [{"kind": "v", "node": "b"}])["traces"]
    assert max(t["v(b)"]) > 1.5  # overshoot present
    assert max_err(t, "v(b)", vc) < 5e-3
