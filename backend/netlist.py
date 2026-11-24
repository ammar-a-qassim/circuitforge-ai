"""Canonical circuit JSON (schema v1), ERC, and SPICE netlist generation.

The SPICE text is generated only from validated, typed fields; identifiers are
restricted to a safe charset, so user input can never inject SPICE directives
(.include, .control, shell commands, ...). See docs/06_security_compliance.md.
"""
from __future__ import annotations

from collections import defaultdict
from typing import Annotated, Literal, Union

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

SCHEMA_VERSION = "1.0"
GROUND = "0"
GROUND_ALIASES = {"0", "gnd"}
MAX_COMPONENTS = 500
MAX_TRAN_POINTS = 1_000_000

Id = Annotated[str, Field(pattern=r"^[A-Za-z][A-Za-z0-9_]{0,31}$")]
Node = Annotated[str, Field(pattern=r"^[A-Za-z0-9_]{1,32}$")]
Pos = Annotated[float, Field(gt=0, le=1e15)]
Volt = Annotated[float, Field(ge=-1e4, le=1e4)]
Amp = Annotated[float, Field(ge=-1e3, le=1e3)]
Time = Annotated[float, Field(ge=0, le=10)]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


def _norm_node(n: str) -> str:
    """SPICE node names are case-insensitive; 'gnd' is an alias of ground '0'."""
    n = n.lower()
    return GROUND if n in GROUND_ALIASES else n


class Pulse(_Strict):
    """SPICE PULSE(v1 v2 delay rise fall width period). The DC operating point uses v1."""
    v1: float = Field(ge=-1e4, le=1e4)
    v2: float = Field(ge=-1e4, le=1e4)
    delay: Time = 0.0
    rise: Annotated[float, Field(gt=0, le=10)] = 1e-9
    fall: Annotated[float, Field(gt=0, le=10)] = 1e-9
    width: Annotated[float, Field(gt=0, le=1e3)] = 1e3
    period: Annotated[float, Field(gt=0, le=1e3)] = 2e3


class _TwoTerminal(_Strict):
    id: Id
    nodes: tuple[Node, Node]

    @field_validator("nodes")
    @classmethod
    def _normalize(cls, v):
        return (_norm_node(v[0]), _norm_node(v[1]))


class Resistor(_TwoTerminal):
    type: Literal["resistor"]
    resistance: Pos


class Capacitor(_TwoTerminal):
    type: Literal["capacitor"]
    capacitance: Pos


class Inductor(_TwoTerminal):
    type: Literal["inductor"]
    inductance: Pos


class VSource(_TwoTerminal):
    """nodes = [positive, negative]."""
    type: Literal["vsource"]
    dc: Volt = 0.0
    pulse: Pulse | None = None


class ISource(_TwoTerminal):
    """nodes = [n_plus, n_minus]; positive current flows from n_plus through the
    source to n_minus, i.e. it is pushed OUT of n_minus into the circuit."""
    type: Literal["isource"]
    dc: Amp = 0.0
    pulse: Pulse | None = None


Component = Annotated[Union[Resistor, Capacitor, Inductor, VSource, ISource],
                      Field(discriminator="type")]


class OpAnalysis(_Strict):
    type: Literal["op"]


class TranAnalysis(_Strict):
    type: Literal["tran"]
    step: Annotated[float, Field(gt=0, le=10)]
    stop: Annotated[float, Field(gt=0, le=10)]

    @model_validator(mode="after")
    def _budget(self):
        if self.stop < self.step:
            raise ValueError("stop must be >= step")
        if self.stop / self.step > MAX_TRAN_POINTS:
            raise ValueError(f"stop/step exceeds {MAX_TRAN_POINTS} points")
        return self


Analysis = Annotated[Union[OpAnalysis, TranAnalysis], Field(discriminator="type")]


class VoltageProbe(_Strict):
    kind: Literal["v"]
    node: Node

    @field_validator("node")
    @classmethod
    def _normalize(cls, v):
        return _norm_node(v)


class CurrentProbe(_Strict):
    """Branch current through a vsource or inductor (SPICE sign convention:
    positive = flowing into the first node, through the element, out the second)."""
    kind: Literal["i"]
    component: Id


Probe = Annotated[Union[VoltageProbe, CurrentProbe], Field(discriminator="kind")]

_PREFIX = {"resistor": "R", "capacitor": "C", "inductor": "L", "vsource": "V", "isource": "I"}


class Circuit(_Strict):
    schema_version: Literal["1.0"] = SCHEMA_VERSION
    name: str = Field(default="untitled", max_length=100, pattern=r"^[^\r\n]*$")
    components: list[Component] = Field(min_length=1, max_length=MAX_COMPONENTS)
    analysis: Analysis
    probes: list[Probe] | None = Field(default=None, max_length=100)

    @model_validator(mode="after")
    def _refs(self):
        seen: set[str] = set()
        for c in self.components:
            key = c.id.lower()
            if key in seen:
                raise ValueError(f"duplicate component id {c.id!r} (ids are case-insensitive)")
            seen.add(key)
        by_id = {c.id.lower(): c for c in self.components}
        nodes = self.nodes()
        for p in self.probes or []:
            if p.kind == "v" and p.node not in nodes:
                raise ValueError(f"probe references unknown node {p.node!r}")
            if p.kind == "i":
                c = by_id.get(p.component.lower())
                if c is None or c.type not in ("vsource", "inductor"):
                    raise ValueError(f"current probe {p.component!r} must name a vsource or inductor")
        return self

    def nodes(self) -> set[str]:
        return {n for c in self.components for n in c.nodes}

    def resolved_probes(self) -> list[Probe]:
        """Explicit probes, or by default every non-ground node voltage + every vsource current."""
        if self.probes:
            return list(self.probes)
        out: list[Probe] = [VoltageProbe(kind="v", node=n) for n in sorted(self.nodes() - {GROUND})]
        out += [CurrentProbe(kind="i", component=c.id) for c in self.components if c.type == "vsource"]
        return out


# ---------------------------------------------------------------- ERC

class Issue(BaseModel):
    severity: Literal["error", "warning"]
    code: str
    message: str
    refs: list[str] = []


def erc(circuit: Circuit) -> list[Issue]:
    """Electrical rule check. Errors make the circuit unsimulatable (singular matrix)."""
    issues: list[Issue] = []
    terminals: dict[str, list[str]] = defaultdict(list)
    for c in circuit.components:
        for n in c.nodes:
            terminals[n].append(c.id)

    if GROUND not in terminals:
        issues.append(Issue(severity="error", code="no_ground",
                            message="circuit has no ground node ('0' or 'gnd')"))

    for n, comps in sorted(terminals.items()):
        if len(comps) < 2:
            issues.append(Issue(severity="error", code="open_net", refs=[n, *comps],
                                message=f"node {n!r} connects to only one terminal ({comps[0]}): open/floating net"))

    for c in circuit.components:
        if c.nodes[0] == c.nodes[1]:
            if c.type == "vsource":
                issues.append(Issue(severity="error", code="shorted_source", refs=[c.id],
                                    message=f"voltage source {c.id} has both terminals on node {c.nodes[0]!r}"))
            else:
                issues.append(Issue(severity="warning", code="shorted_component", refs=[c.id],
                                    message=f"{c.id} has both terminals on node {c.nodes[0]!r} and has no effect"))

    # DC path to ground: capacitors and current sources do not conduct DC.
    adj: dict[str, set[str]] = defaultdict(set)
    for c in circuit.components:
        if c.type in ("resistor", "inductor", "vsource"):
            a, b = c.nodes
            adj[a].add(b)
            adj[b].add(a)
    reach, stack = {GROUND}, [GROUND]
    while stack:
        for m in adj[stack.pop()] - reach:
            reach.add(m)
            stack.append(m)
    if GROUND in terminals:
        for n in sorted(set(terminals) - reach):
            issues.append(Issue(severity="error", code="no_dc_path", refs=[n],
                                message=f"node {n!r} has no DC path to ground (only capacitors/current sources)"))

    # Loops made only of voltage sources and inductors short a source at DC.
    parent: dict[str, str] = {}

    def find(x: str) -> str:
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for c in circuit.components:
        if c.type in ("vsource", "inductor") and c.nodes[0] != c.nodes[1]:
            ra, rb = find(c.nodes[0]), find(c.nodes[1])
            if ra == rb:
                issues.append(Issue(severity="error", code="vsource_loop", refs=[c.id],
                                    message=f"{c.id} closes a loop of only voltage sources/inductors"))
            else:
                parent[ra] = rb

    # Transient settings that make the result misleading (simulation still runs).
    an = circuit.analysis
    if an.type == "tran":
        for c in circuit.components:
            p = getattr(c, "pulse", None)
            if p is None:
                continue
            if p.delay >= an.stop:
                issues.append(Issue(severity="warning", code="source_inactive", refs=[c.id],
                                    message=f"{c.id} pulse starts at {p.delay:g}s, after the {an.stop:g}s stop time"))
            elif p.period < an.stop and (p.width < 5 * an.step or p.period < 20 * an.step):
                issues.append(Issue(severity="warning", code="undersampled_source", refs=[c.id],
                                    message=f"{c.id} pulse (width {p.width:g}s, period {p.period:g}s) is too fast "
                                            f"for step {an.step:g}s; use step <= {min(p.width / 5, p.period / 20):g}s"))
    return issues


# ---------------------------------------------------------------- SPICE

def _f(x: float) -> str:
    return f"{x:.12g}"


def spice_name(c) -> str:
    return f"{_PREFIX[c.type]}_{c.id}"


def _source_value(c: VSource | ISource) -> str:
    if c.pulse is None:
        return f"DC {_f(c.dc)}"
    p = c.pulse
    return (f"DC {_f(p.v1)} PULSE({_f(p.v1)} {_f(p.v2)} {_f(p.delay)} {_f(p.rise)} "
            f"{_f(p.fall)} {_f(p.width)} {_f(p.period)})")


def probe_label(p: Probe) -> str:
    return f"v({p.node})" if p.kind == "v" else f"i({p.component})"


def to_spice(circuit: Circuit, output_file: str = "out.txt") -> str:
    by_id = {c.id.lower(): c for c in circuit.components}
    lines = [f"* CircuitForge circuit schema {circuit.schema_version}"]
    for c in circuit.components:
        a, b = c.nodes
        if c.type == "resistor":
            val = _f(c.resistance)
        elif c.type == "capacitor":
            val = _f(c.capacitance)
        elif c.type == "inductor":
            val = _f(c.inductance)
        else:
            val = _source_value(c)
        lines.append(f"{spice_name(c)} {a} {b} {val}")

    vecs = []
    for p in circuit.resolved_probes():
        if p.kind == "v":
            vecs.append(f"v({p.node})")
        else:
            vecs.append(f"i({spice_name(by_id[p.component.lower()])})")

    an = circuit.analysis
    cmd = "op" if an.type == "op" else f"tran {_f(an.step)} {_f(an.stop)} 0 {_f(an.step)}"
    lines += [".control", "set filetype=ascii", "set wr_singlescale", "set wr_vecnames",
              cmd, f"wrdata {output_file} {' '.join(vecs)}", "quit", ".endc", ".end", ""]
    return "\n".join(lines)
