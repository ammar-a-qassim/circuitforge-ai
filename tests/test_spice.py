"""Golden checks: ngspice results vs closed-form solutions (docs/03 test catalog)."""
import math
import pytest
from backend import spice

pytestmark = pytest.mark.skipif(not spice.ngspice_available(), reason="ngspice not installed")


@pytest.mark.parametrize("vin,r1,r2", [
    (5, 1e3, 1e3), (12, 10e3, 4.7e3), (3.3, 1e6, 2.2e6), (-15, 470, 100), (1000, 1e9, 1e3),
])
def test_divider_matches_analytic(vin, r1, r2):
    vout, res = spice.simulate_divider(vin, r1, r2)
    expected = vin * r2 / (r1 + r2)
    assert vout == pytest.approx(expected, rel=1e-6, abs=1e-9)
    assert res.metadata["engine_version"] != "unknown"


def test_rc_step_matches_exponential():
    res = spice.simulate_rc_step(v_step=5.0, r=1e3, c=1e-6)
    tau = 1e-3
    # 63.2 % at t = tau (planning/07 Day 3)
    assert spice.interpolate(res.data, tau) / 5.0 == pytest.approx(1 - math.exp(-1), abs=2e-3)
    # whole waveform within 1 % of full scale of the closed form
    worst = max(abs(v - spice.rc_analytic(t, 5.0, tau)) for t, v in res.data)
    assert worst < 0.05
    assert res.metadata["params"]["tau"] == pytest.approx(tau)
    assert len(res.metadata["netlist_sha256"]) == 64


def test_rc_scales_with_tau():
    res = spice.simulate_rc_step(v_step=1.0, r=10e3, c=100e-9)  # tau = 1 ms again, different R/C
    assert spice.interpolate(res.data, 1e-3) == pytest.approx(1 - math.exp(-1), abs=2e-3)
