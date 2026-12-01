"""Part catalog (schemas/parts.v1.json) and SPICE models for the catalog parts.

The catalog is shared with the editor (frontend/src/parts.ts). It holds what both
sides need: pin names and order, parameters, breadboard footprints, which pins
conduct at DC. The SPICE text is generated here only, from validated numbers and
regex-checked node/id names, so user input can never inject SPICE directives.

Fidelity: discrete semiconductors use published-style device models (diodes, BJTs)
or simple level-1 approximations (MOSFETs); the LM358 and 78xx are behavioural.
Parts marked sim "stub" (microcontrollers, modules, logic ICs) are *not* simulated
functionally: they become a supply load plus high-impedance pins, and ERC says so.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

CATALOG = json.loads((Path(__file__).resolve().parent.parent / "schemas" / "parts.v1.json").read_text())
PARTS: dict[str, dict] = CATALOG["parts"]
CORE = frozenset(k for k, v in PARTS.items() if v.get("core"))
EXTRA = tuple(sorted(k for k in PARTS if k not in CORE))

HIGH_Z = 1e9          # input leakage / open switch / unconnected stub pin
CLOSED = 0.05         # closed switch contact


def spec(kind: str) -> dict:
    return PARTS[kind]


def validate_params(kind: str, params: dict) -> dict:
    """Check params against the catalog and fill defaults. Raises ValueError."""
    decl = PARTS[kind]["params"]
    unknown = sorted(set(params) - set(decl))
    if unknown:
        raise ValueError(f"{kind} has no parameter {unknown[0]!r} (has: {', '.join(decl) or 'none'})")
    out = {}
    for name, d in decl.items():
        v = params.get(name, d["default"])
        if d["type"] == "enum":
            if v not in d["options"]:
                raise ValueError(f"{kind}.{name} must be one of {d['options']}")
        else:
            if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
                raise ValueError(f"{kind}.{name} must be a number")
            v = float(v)
            if "min" in d and v < d["min"]:
                raise ValueError(f"{kind}.{name} must be >= {d['min']:g}")
            if "min_exclusive" in d and v <= d["min_exclusive"]:
                raise ValueError(f"{kind}.{name} must be > {d['min_exclusive']:g}")
            if "max" in d and v > d["max"]:
                raise ValueError(f"{kind}.{name} must be <= {d['max']:g}")
        out[name] = v
    return out


def dc_pairs(kind: str) -> list[tuple[int, int]]:
    """Pin pairs with a DC path through the part (ERC 'no_dc_path')."""
    s = PARTS[kind]
    pairs = [tuple(p) for p in s["dc"]]
    if s["sim"] == "stub":
        pairs += [(i, s["ref"]) for i in range(len(s["pins"])) if i != s["ref"]]
    return pairs


def is_stub(kind: str) -> bool:
    return PARTS.get(kind, {}).get("sim") == "stub"


def nc_ok(kind: str) -> bool:
    return bool(PARTS.get(kind, {}).get("nc_ok"))


# ---------------------------------------------------------------- device models

_VT = 0.025852  # thermal voltage at 27 °C


def _led_model(vf: float) -> str:
    """Diode whose forward drop is vf at 20 mA (N = 2, RS = 5 Ω)."""
    is_ = 0.02 * math.exp(-(vf - 0.1) / (2 * _VT))
    return f"D(IS={is_:.4g} N=2 RS=5 CJO=20p BV=5 IBV=10u)"


LED_VF = {"red": 2.0, "yellow": 2.1, "green": 2.2, "blue": 3.1, "white": 3.1}

MODELS = {
    **{f"LED_{c.upper()}": _led_model(v) for c, v in LED_VF.items()},
    "D1N4148": "D(IS=2.52n RS=0.568 N=1.752 CJO=4p M=0.4 TT=20n BV=100 IBV=100u)",
    "D1N4007": "D(IS=7.03n RS=0.0341 N=1.808 CJO=10p M=0.333 TT=5u BV=1000 IBV=5u)",
    "D1N5819": "D(IS=31.7u RS=0.051 N=1.373 CJO=110p M=0.35 BV=40 IBV=1m)",
    "D1N4733A": "D(IS=1n RS=1.5 N=1.5 BV=5.1 IBV=49m)",
    "D1N4742A": "D(IS=1n RS=5 N=1.5 BV=12 IBV=21m)",
    "Q2N3904": ("NPN(IS=6.734f XTI=3 EG=1.11 VAF=74.03 BF=416.4 NE=1.259 ISE=6.734f IKF=66.78m XTB=1.5 BR=0.7371 "
                "NC=2 ISC=0 IKR=0 RC=1 CJC=3.638p MJC=0.3085 VJC=0.75 FC=0.5 CJE=4.493p MJE=0.2593 VJE=0.75 "
                "TR=239.5n TF=301.2p ITF=0.4 VTF=4 XTF=2 RB=10)"),
    "Q2N2222A": ("NPN(IS=14.34f XTI=3 EG=1.11 VAF=74.03 BF=255.9 NE=1.307 ISE=14.34f IKF=0.2847 XTB=1.5 BR=6.092 "
                 "NC=2 ISC=0 IKR=0 RC=1 CJC=7.306p MJC=0.3416 VJC=0.75 FC=0.5 CJE=22.01p MJE=0.377 VJE=0.75 "
                 "TR=46.91n TF=411.1p ITF=0.6 VTF=1.7 XTF=3 RB=10)"),
    "Q2N3906": ("PNP(IS=1.41f XTI=3 EG=1.11 VAF=18.7 BF=180.7 NE=1.5 ISE=0 IKF=80m XTB=1.5 BR=4.977 NC=2 ISC=0 "
                "IKR=0 RC=2.5 CJC=9.728p MJC=0.5776 VJC=0.75 FC=0.5 CJE=8.063p MJE=0.3677 VJE=0.75 TR=33.42n "
                "TF=179.3p ITF=0.4 VTF=4 XTF=6 RB=10)"),
    # level-1 approximations: right threshold and on-resistance, not datasheet-accurate
    "M2N7000": "NMOS(LEVEL=1 VTO=2.1 KP=0.1 LAMBDA=0.01 RD=1 RS=0.5 CGSO=20n CGDO=5n)",
    "MIRLZ44N": "NMOS(LEVEL=1 VTO=1.8 KP=30 LAMBDA=0.005 RD=0.01 RS=0.005 CGSO=1u CGDO=0.2u)",
}

REGULATOR_VOUT = {"7805": 5.0, "7809": 9.0, "7812": 12.0}


def emit(kind: str, cid: str, nodes: list[str], p: dict, f) -> tuple[list[str], set[str]]:
    """SPICE lines for one catalog part and the .model names it needs.

    `f` formats numbers; ids and nodes are already validated. Internal nodes are
    named '<id>__<tag>'; user nets may not contain '__' (see netlist._norm_node).
    """
    n = nodes
    inner = lambda tag: f"{cid.lower()}__{tag}"  # noqa: E731
    lines: list[str] = []
    models: set[str] = set()

    def R(tag, a, b, v):
        if a != b:
            lines.append(f"R_{cid}{tag} {a} {b} {f(v)}")

    def D(tag, a, k, model):
        models.add(model)
        lines.append(f"D_{cid}{tag} {a} {k} {model}")

    s = PARTS[kind]
    if s["sim"] == "stub":
        ref = n[s["ref"]]
        loads = {i: ohms for i, ohms in s["loads"]}
        for i in range(len(n)):
            if i != s["ref"]:
                R(f"_{i}", n[i], ref, loads.get(i, HIGH_Z))
        return lines, models

    if kind == "cap_elec":
        lines.append(f"C_{cid} {n[0]} {n[1]} {f(p['capacitance'])}")
    elif kind == "potentiometer":
        r, pos = p["resistance"], p["position"]
        R("_a", n[0], n[1], max(r * pos, 1e-3))
        R("_b", n[1], n[2], max(r * (1 - pos), 1e-3))
    elif kind == "ldr":
        R("", n[0], n[1], p["resistance"])
    elif kind == "thermistor":
        t = p["temperature"] + 273.15
        R("", n[0], n[1], p["r25"] * math.exp(p["beta"] * (1 / t - 1 / 298.15)))
    elif kind == "fuse":
        R("", n[0], n[1], 0.1)
    elif kind == "battery":
        lines.append(f"V_{cid} {inner('v')} {n[1]} DC {f(p['voltage'])}")
        lines.append(f"R_{cid} {n[0]} {inner('v')} {f(p['resistance'])}")
    elif kind == "pushbutton":
        R("", n[0], n[1], CLOSED if p["state"] == "pressed" else HIGH_Z)
    elif kind == "slide_switch":
        R("_a", n[1], n[0], CLOSED if p["position"] == "A" else HIGH_Z)
        R("_b", n[1], n[2], CLOSED if p["position"] == "B" else HIGH_Z)
    elif kind == "lm35":
        lines.append(f"V_{cid} {n[1]} {n[2]} DC {f(0.01 * p['temperature'])}")
        R("_q", n[0], n[2], 83e3)  # ~60 µA quiescent at 5 V
    elif kind == "led":
        D("", n[0], n[1], f"LED_{p['color'].upper()}")
    elif kind == "led_rgb":
        for tag, pin, color in (("_r", 0, "RED"), ("_g", 2, "GREEN"), ("_b", 3, "BLUE")):
            D(tag, n[pin], n[1], f"LED_{color}")
    elif kind == "seven_segment":
        com = s["pins"].index("COM")
        for i, name in enumerate(s["pins"]):
            if i != com:
                D(f"_{name.lower()}", n[i], n[com], "LED_RED")
    elif kind == "buzzer":
        R("", n[0], n[1], 200.0)
    elif kind in ("speaker", "lamp"):
        R("", n[0], n[1], p["resistance"])
    elif kind == "motor":
        R("", n[0], inner("m"), p["resistance"])
        lines.append(f"L_{cid} {inner('m')} {n[1]} {f(p['inductance'])}")
    elif kind in ("diode", "zener", "schottky"):
        D("", n[0], n[1], f"D{p['model']}")
    elif kind in ("npn", "pnp"):  # pins E, B, C
        models.add(f"Q{p['model']}")
        lines.append(f"Q_{cid} {n[2]} {n[1]} {n[0]} Q{p['model']}")
    elif kind == "nmos":  # pins S, G, D
        models.add(f"M{p['model']}")
        lines.append(f"M_{cid} {n[2]} {n[1]} {n[0]} {n[0]} M{p['model']}")
        R("_g", n[1], n[0], HIGH_Z)
    elif kind == "nmos_power":  # pins G, D, S
        models.add(f"M{p['model']}")
        lines.append(f"M_{cid} {n[1]} {n[0]} {n[2]} {n[2]} M{p['model']}")
        R("_g", n[0], n[2], HIGH_Z)
    elif kind == "regulator":  # pins IN, GND, OUT
        vin, gnd, out = n
        vout = REGULATOR_VOUT[p["model"]]
        lines.append(f"B_{cid} {inner('o')} {gnd} V = min({f(vout)}, max(v({vin},{gnd}) - 2, 0))")
        lines.append(f"V_{cid}_o {inner('o')} {out} DC 0")
        # the load current comes out of IN, plus ~5 mA quiescent
        lines.append(f"B_{cid}_i {vin} {gnd} I = max(i(V_{cid}_o), 0) + 5m")
        R("_q", vin, gnd, 1e6)
    elif kind == "lm358":  # 1OUT 1IN- 1IN+ GND 2IN+ 2IN- 2OUT VCC
        gnd, vcc = n[3], n[7]
        top = f"max(v({vcc},{gnd}) - 1.5, 0.01)"
        for tag, out, inn, inp in (("_a", n[0], n[1], n[2]), ("_b", n[6], n[5], n[4])):
            # open-loop gain 1e5, output swings smoothly between GND and VCC - 1.5 V
            lines.append(f"B_{cid}{tag} {out} {gnd} V = 0.5*{top}*(1 + tanh(2e5*v({inp},{inn})/{top}))")
            R(f"{tag}p", inp, gnd, HIGH_Z)
            R(f"{tag}n", inn, gnd, HIGH_Z)
        R("_q", vcc, gnd, 7e3)  # ~0.7 mA supply current at 5 V
    elif kind == "joystick":  # GND +5V VRx VRy SW
        gnd, vcc = n[0], n[1]
        for tag, pin, pos in (("_x", n[2], p["x"]), ("_y", n[3], p["y"])):
            R(f"{tag}h", vcc, pin, max(10e3 * (1 - pos), 1.0))
            R(f"{tag}l", pin, gnd, max(10e3 * pos, 1.0))
        R("_sw", n[4], gnd, CLOSED if p["button"] == "pressed" else HIGH_Z)
    else:  # pragma: no cover - guarded by test_every_catalog_part_has_a_model
        raise NotImplementedError(kind)
    return lines, models
