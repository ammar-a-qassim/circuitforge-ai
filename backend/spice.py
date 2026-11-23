"""ngspice runner for fixed reference circuits (fidelity L2).

Netlists are generated here from validated numbers only; this module never
accepts user-supplied netlist text (see docs/06_security_compliance.md).
Each run executes in a throwaway temp dir with a timeout and returns
reproducibility metadata (docs/02_architecture_data.md).
"""
from __future__ import annotations

import hashlib
import math
import platform
import re
import shutil
import subprocess
import tempfile
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

TIMEOUT_S = 30


class SpiceError(RuntimeError):
    pass


@dataclass
class SpiceResult:
    netlist: str
    stdout: str
    data: list[tuple[float, float]] = field(default_factory=list)
    metadata: dict = field(default_factory=dict)
    output_text: str = ""


def ngspice_available() -> bool:
    return shutil.which("ngspice") is not None


def ngspice_version() -> str:
    out = subprocess.run(["ngspice", "-v"], capture_output=True, text=True, timeout=10).stdout
    m = re.search(r"ngspice-(\S+)", out)
    return m.group(1) if m else "unknown"


def run_netlist(netlist: str, output_file: str | None = None) -> SpiceResult:
    """Run a trusted, internally generated netlist in batch mode."""
    if not ngspice_available():
        raise SpiceError("ngspice not installed: sudo apt install ngspice")
    with tempfile.TemporaryDirectory(prefix="cf_ngspice_") as d:
        wd = Path(d)
        (wd / "circuit.cir").write_text(netlist)
        try:
            proc = subprocess.run(["ngspice", "-b", "circuit.cir"], cwd=wd,
                                  capture_output=True, text=True, timeout=TIMEOUT_S)
        except subprocess.TimeoutExpired as e:
            raise SpiceError(f"ngspice timed out after {TIMEOUT_S}s") from e
        if proc.returncode != 0:
            raise SpiceError(f"ngspice failed ({proc.returncode}): {proc.stderr or proc.stdout}")
        data: list[tuple[float, float]] = []
        output_text = ""
        if output_file:
            path = wd / output_file
            if not path.exists():
                raise SpiceError(f"ngspice produced no {output_file}: {proc.stdout}")
            output_text = path.read_text()
            for line in output_text.splitlines():
                cols = line.split()
                try:
                    data.append((float(cols[0]), float(cols[1])))
                except (ValueError, IndexError):
                    continue  # header line
    warnings = [l.strip() for l in (proc.stdout + proc.stderr).splitlines()
                if re.search(r"warning|timestep too small|singular", l, re.I)]
    metadata = {
        "engine": "ngspice",
        "engine_version": ngspice_version(),
        "fidelity": "L2",
        "netlist_sha256": hashlib.sha256(netlist.encode()).hexdigest(),
        "os": platform.platform(),
        "arch": platform.machine(),
        "run_at": datetime.now(timezone.utc).isoformat(),
        "warnings": warnings,
    }
    return SpiceResult(netlist=netlist, stdout=proc.stdout, data=data, metadata=metadata,
                       output_text=output_text)


def simulate_divider(vin: float, r1: float, r2: float) -> tuple[float, SpiceResult]:
    """DC operating point of a resistive divider; returns (vout, result)."""
    netlist = f"""* CircuitForge resistive divider
Vin in 0 DC {vin:.12g}
R1 in out {r1:.12g}
R2 out 0 {r2:.12g}
.control
op
print v(out)
quit
.endc
.end
"""
    res = run_netlist(netlist)
    m = re.search(r"^v\(out\)\s*=\s*(\S+)", res.stdout, re.M | re.I)
    if not m:
        raise SpiceError(f"could not parse v(out) from ngspice output: {res.stdout}")
    res.metadata.update(analysis="op", circuit="divider", params={"vin": vin, "r1": r1, "r2": r2})
    return float(m.group(1)), res


def simulate_rc_step(v_step: float = 5.0, r: float = 1e3, c: float = 1e-6,
                     t_stop: float | None = None, t_step: float | None = None) -> SpiceResult:
    """Transient response of an RC low-pass to a step; data = [(t, v_out)]."""
    tau = r * c
    t_stop = t_stop or 5 * tau
    t_step = t_step or tau / 100
    netlist = f"""* CircuitForge RC step transient
Vin in 0 PULSE(0 {v_step:.12g} 0 1n 1n {10 * t_stop:.12g} {20 * t_stop:.12g})
R1 in out {r:.12g}
C1 out 0 {c:.12g}
.tran {t_step:.12g} {t_stop:.12g}
.control
set filetype=ascii
run
wrdata rc_output.txt v(out)
quit
.endc
.end
"""
    res = run_netlist(netlist, output_file="rc_output.txt")
    res.metadata.update(analysis="tran", circuit="rc_step",
                        params={"v_step": v_step, "r": r, "c": c, "tau": tau,
                                "t_stop": t_stop, "t_step": t_step})
    return res


def rc_analytic(t: float, v_step: float, tau: float) -> float:
    return v_step * (1 - math.exp(-t / tau))


def interpolate(data: list[tuple[float, float]], t: float) -> float:
    for (t0, v0), (t1, v1) in zip(data, data[1:]):
        if t0 <= t <= t1:
            return v0 if t1 == t0 else v0 + (v1 - v0) * (t - t0) / (t1 - t0)
    raise ValueError(f"t={t} outside simulated range")


def simulate_circuit(circuit) -> dict:
    """Run a validated backend.netlist.Circuit. ERC must already be clean.

    Returns {"analysis", "values"|"traces", "metadata"}: for op, values maps each
    probe label (e.g. "v(out)", "i(V1)") to a float; for tran, traces maps
    "time" and each probe label to a list of floats.
    """
    from backend.netlist import probe_label, to_spice

    netlist = to_spice(circuit, output_file="out.txt")
    res = run_netlist(netlist, output_file="out.txt")
    rows = []
    for line in res.output_text.splitlines()[1:]:  # first line is the vector-name header
        if line.strip():
            rows.append([float(x) for x in line.split()])
    labels = [probe_label(p) for p in circuit.resolved_probes()]
    if not rows or len(rows[0]) != len(labels) + 1:
        raise SpiceError(f"unexpected ngspice output shape: {res.output_text[:500]}")
    res.metadata.update(analysis=circuit.analysis.type, circuit=circuit.name,
                        schema_version=circuit.schema_version, points=len(rows))
    if circuit.analysis.type == "op":
        # with wr_singlescale, column 0 is a dummy scale for op
        return {"analysis": "op", "values": dict(zip(labels, rows[0][1:])), "metadata": res.metadata}
    cols = list(zip(*rows))
    traces = {"time": list(cols[0])}
    traces.update({lab: list(col) for lab, col in zip(labels, cols[1:])})
    return {"analysis": "tran", "traces": traces, "metadata": res.metadata}
