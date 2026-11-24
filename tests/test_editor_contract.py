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


# ---- roadmap weeks 7-8 exit gate: three test circuits from the editor, checked vs theory

def _tran(name):
    return spice.simulate_circuit(Circuit.model_validate(FIXTURE[name]))["traces"]


def _cross(t, y, level, rising=True):
    out = []
    for i in range(1, len(t)):
        a, b = y[i - 1] - level, y[i] - level
        if (a < 0 <= b) if rising else (a > 0 >= b):
            out.append(t[i - 1] + (t[i] - t[i - 1]) * (-a) / (b - a))
    return out


@pytest.mark.skipif(not spice.ngspice_available(), reason="ngspice not installed")
def test_gate_rc_rise_time():
    tr = _tran("rc")
    t, y = tr["time"], tr["v(out)"]
    lo, hi = 0.0, 5.0  # analytic levels (record ends at 5 tau, so use theory, not max)
    rise = _cross(t, y, lo + 0.9 * hi)[0] - _cross(t, y, lo + 0.1 * hi)[0]
    assert rise == pytest.approx(1e-3 * math.log(9), rel=5e-3)


@pytest.mark.skipif(not spice.ngspice_available(), reason="ngspice not installed")
def test_gate_rlc_ringing():
    r, l, c = 2.0, 1e-3, 1e-6
    a = r / (2 * l)
    wd = math.sqrt(1 / (l * c) - a * a)
    tr = _tran("rlc")
    t, y = tr["time"], tr["v(out)"]
    ups = _cross(t, y, 1.0)  # rising crossings of the final value are spaced exactly 2*pi/wd
    period = (ups[-1] - ups[0]) / (len(ups) - 1)
    assert 1 / period == pytest.approx(wd / (2 * math.pi), rel=2e-3)  # 5030.5 Hz
    assert max(y) == pytest.approx(1 + math.exp(-a * math.pi / wd), rel=2e-3)  # first peak


@pytest.mark.skipif(not spice.ngspice_available(), reason="ngspice not installed")
def test_gate_pwm_average():
    tr = _tran("pwm")
    t, y, vin = tr["time"], tr["v(out)"], tr["v(pwm)"]
    t0 = t[-1] - 10e-3  # last 10 PWM periods, after 8 tau of settling
    def avg(sig):
        area = sum((sig[i] + sig[i - 1]) / 2 * (t[i] - t[i - 1]) for i in range(1, len(t)) if t[i - 1] >= t0)
        return area / (t[-1] - t0)
    expected = 5 * (2.5e-4 + 1e-6) / 1e-3  # 25 % duty incl. half of each 1 us edge
    assert avg(vin) == pytest.approx(expected, rel=1e-2)
    assert avg(y) == pytest.approx(expected, rel=1e-2)  # RC filter preserves the DC average
    ripple = max(y[i] for i in range(len(t)) if t[i] >= t0) - min(y[i] for i in range(len(t)) if t[i] >= t0)
    assert ripple == pytest.approx(5 * 0.25 * 0.75 * 1e-3 / 10e-3, rel=0.1)  # small-ripple approx ~94 mV
