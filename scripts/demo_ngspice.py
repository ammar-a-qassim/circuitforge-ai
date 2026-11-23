"""Run the RC step reference circuit in ngspice, verify against the analytic
curve, and write rc_output.txt plus rc_output.meta.json to the current directory."""
import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend import spice  # noqa: E402

if not spice.ngspice_available():
    raise SystemExit("Install ngspice: sudo apt install ngspice")

V, R, C = 5.0, 1e3, 1e-6
tau = R * C
res = spice.simulate_rc_step(V, R, C)
v_tau = spice.interpolate(res.data, tau)
worst = max(abs(v - spice.rc_analytic(t, V, tau)) for t, v in res.data)
res.metadata["verification"] = {
    "v_at_tau": v_tau, "expected_v_at_tau": V * (1 - math.exp(-1)),
    "max_abs_error_v": worst, "passed": worst < 0.01 * V,
}
out = Path.cwd() / "rc_output.txt"
out.write_text("".join(f"{t:.8e} {v:.8e}\n" for t, v in res.data))
(Path.cwd() / "rc_output.meta.json").write_text(json.dumps(res.metadata, indent=2))
print(f"Generated {out} + rc_output.meta.json  (ngspice {res.metadata['engine_version']})")
print(f"tau={tau*1e3:g} ms  V(tau)={v_tau:.4f} V  expected={V*(1-math.exp(-1)):.4f} V  "
      f"max error={worst*1e3:.2f} mV  -> {'PASS' if res.metadata['verification']['passed'] else 'FAIL'}")
sys.exit(0 if res.metadata["verification"]["passed"] else 1)
